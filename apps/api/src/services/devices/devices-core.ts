import {
  type DeviceAgentMe,
  type DeviceCheckedIn,
  type DeviceCheckIn,
  type DeviceEnrolled,
  type DeviceEnrolment,
  type DeviceInfo,
  type Invalid,
  type ListDevices,
  type StartDeviceEnrolment,
  Unauthorized,
  type EnrolDevice,
} from "@comp/core/api";
import {
  DEVICE_CHECK_IN_SECONDS,
  DEVICE_ENROLMENT_TTL_SECONDS,
  DeviceChecks,
  type DeviceCheckStatus,
  type DevicePlatform,
  isOneOf,
  DEVICE_CHECK_KINDS,
  DEVICE_CHECK_STATUSES,
  DEVICE_PLATFORMS,
} from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import { Effect, Option, Schema } from "effect";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  forbidden,
  isManager,
  notFound,
  txidOf,
} from "../compliance/context.ts";
import type { Actor } from "../record-writes.ts";
import { type DbTx, transactWithTxid } from "../txid.ts";
import {
  cryptoRandom,
  DEVICE_TOKEN_GRACE_DAYS,
  DEVICE_TOKEN_ROTATE_DAYS,
  enrolmentCodes,
  hashSecret,
  newDeviceToken,
  type RandomBytes,
} from "./tokens.ts";
import { expectedChecks, overallStatus, type StoredCheck, verdictOf } from "./verdict.ts";

/**
 * Devices (spec 9.6, 11, 12). Members list devices, enrol their own and remove one; the agent
 * enrols with a one-time code and its PKCE verifier, then checks in with its token. A check-in
 * replaces the device's checks with the whole expected set, writes its person's `device` check
 * and records `device.checked` once per run; a removal ends the token and records
 * `device.removed`. The hub derives the fleet signals and tasks from these rows.
 */

/** The device a valid agent token names (`CurrentDevice`). */
export interface AgentDevice {
  readonly deviceId: string;
  readonly workspaceId: string;
  readonly personId: string;
  /** The request came with the token a rotation replaced: the agent never got the new one. */
  readonly viaPreviousToken: boolean;
}

export interface DevicesService {
  readonly list: (
    actor: Actor,
    query: typeof ListDevices.Type,
  ) => Effect.Effect<readonly DeviceInfo[], ComplianceError>;
  readonly startEnrolment: (
    actor: Actor,
    input: typeof StartDeviceEnrolment.Type,
  ) => Effect.Effect<typeof DeviceEnrolment.Type, ComplianceError>;
  readonly remove: (actor: Actor, id: string) => Effect.Effect<{ txid: number }, ComplianceError>;
  readonly enrol: (
    input: typeof EnrolDevice.Type,
  ) => Effect.Effect<typeof DeviceEnrolled.Type, Unauthorized | Invalid>;
  readonly authenticate: (token: string) => Effect.Effect<AgentDevice, Unauthorized>;
  readonly checkIn: (device: AgentDevice, input: DeviceCheckIn) => Effect.Effect<DeviceCheckedIn>;
  readonly me: (device: AgentDevice) => Effect.Effect<typeof DeviceAgentMe.Type>;
}

export interface DevicesDeps extends ComplianceDeps {
  /** Enrolment codes live here, hashed, for `DEVICE_ENROLMENT_TTL_SECONDS`. */
  readonly kv: Parameters<typeof enrolmentCodes>[0];
  readonly random?: RandomBytes;
}

const DAY_MS = 86_400_000;
const TEXT = "pg/text@1";

const INVALID_TOKEN = "The device credential is not valid. Connect this device again.";
const INVALID_CODE = "The enrolment code is not valid. Start the connection again.";

type DeviceRow = NonNullable<Awaited<ReturnType<typeof deviceRow>>>;

const deviceRow = (tx: DbTx, where: { workspaceId?: string; id: string }) =>
  tx.orm.public.Device.where(where).first();

const decodeChecks = Schema.decodeUnknownOption(DeviceChecks);

/** A row's stored checks, or none when they are not the documented shape. */
const checksOf = (row: DeviceRow): DeviceChecks =>
  Option.getOrElse(decodeChecks(row.checks), (): DeviceChecks => ({}));

const statusOf = (value: string): DeviceCheckStatus =>
  isOneOf(DEVICE_CHECK_STATUSES, value) ? value : "unknown";

const platformOf = (value: string): DevicePlatform =>
  isOneOf(DEVICE_PLATFORMS, value) ? value : "linux";

const isoOrNull = (date: Date | null) => (date ? date.toISOString() : null);

/** A device row as the API and the shape show it, without its token hashes and details. */
export function deviceInfo(row: DeviceRow): DeviceInfo {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    person_id: row.personId,
    device_key: row.deviceKey,
    name: row.name,
    hostname: row.hostname,
    platform: platformOf(row.platform),
    os_version: row.osVersion,
    hardware_model: row.hardwareModel,
    serial_number: row.serialNumber,
    agent_version: row.agentVersion,
    status: statusOf(row.status),
    checks: checksOf(row),
    last_run_id: row.lastRunId,
    last_check_in_at: isoOrNull(row.lastCheckInAt),
    token_issued_at: isoOrNull(row.tokenIssuedAt),
    previous_token_expires_at: isoOrNull(row.previousTokenExpiresAt),
    removed_at: isoOrNull(row.removedAt),
    removed_by_id: row.removedById,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** The stored checks as the agent sees them back, in the order of `DEVICE_CHECK_KINDS`. */
function outcomesOf(row: DeviceRow) {
  const checks = checksOf(row);

  return DEVICE_CHECK_KINDS.flatMap((kind) => {
    const check = checks[kind];

    return check ? [{ kind, ...check }] : [];
  });
}

/** `device.checks` and `device.check_details` from one check-in's verdict. */
function storedJson(checks: readonly StoredCheck[]) {
  const results: Record<string, { status: string; reason: string | null; observed_at: string }> =
    {};

  const details: Record<string, { command: string | null; output: string | null }> = {};

  for (const check of checks) {
    results[check.kind] = {
      status: check.status,
      reason: check.reason,
      observed_at: check.observedAt.toISOString(),
    };
    details[check.kind] = { command: check.command, output: check.output };
  }

  return { results, details };
}

/**
 * Whether a device's person may still use it: a person who has not left and is still a member.
 * A device is enrolled by its person's member account, so a person without one (its user was
 * deleted, which clears `person.user_id`) has no device that works.
 */
async function personActive(tx: DbTx, workspaceId: string, personId: string) {
  const person = await tx.orm.public.Person.where({ workspaceId, id: personId }).first();

  if (!person || person.archivedAt !== null || person.status === "left") return null;

  if (person.userId === null) return null;

  const member = await tx.orm.public.Member.where({
    organizationId: workspaceId,
    userId: person.userId,
  }).first();

  return member ? person : null;
}

async function workspaceName(tx: DbTx, workspaceId: string) {
  return (await tx.orm.public.Workspace.where({ id: workspaceId }).first())?.name ?? "";
}

/** A person check's status from its device's: passed while it passes, failed while one fails. */
const personCheckStatus = (status: DeviceCheckStatus) =>
  status === "pass" ? "passed" : status === "fail" ? "failed" : "pending";

/**
 * Writes the person's `device` check for one device (person_check kind `device`, subject the
 * device): passed while the device passes, failed while a check fails, else pending, and
 * `expired` once the device is removed; the row stays. Returns its id and whether its status
 * changed, which the caller records as `person_check.decided`.
 */
async function writePersonCheck(
  tx: DbTx,
  row: { id: string; workspaceId: string; personId: string },
  status: "pending" | "passed" | "failed" | "expired",
  now: Date,
  newId: () => string,
) {
  const before = await tx.orm.public.PersonCheck.where({
    personId: row.personId,
    kind: "device",
    subjectId: row.id,
  })
    .select("status")
    .first();

  const record = JSON.stringify({
    id: newId(),
    workspace_id: row.workspaceId,
    person_id: row.personId,
    subject_id: row.id,
    status,
    decided_at: now.toISOString(),
  });

  const rows = await tx.query(
    tx.raw.sql`INSERT INTO person_check (id, workspace_id, person_id, kind, subject_id, status,
        decided_at, created_at, updated_at)
      SELECT r.id, r.workspace_id, r.person_id, 'device', r.subject_id, r.status, r.decided_at,
             now(), now()
        FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text, person_id text,
             subject_id text, status text, decided_at timestamptz)
      ON CONFLICT (person_id, kind, coalesce(subject_id, '')) DO UPDATE SET
        status = EXCLUDED.status, decided_at = EXCLUDED.decided_at, updated_at = now()
      RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  const id = [...rows][0]?.id;

  if (id === undefined) throw new Error("The device's person check was not written.");

  return { id, changed: before?.status !== status };
}

/** `person_check.decided` for a device check whose status changed. */
const decided = (
  check: { readonly id: string },
  status: "pending" | "passed" | "failed" | "expired",
) => ({
  type: "person_check.decided" as const,
  subjectId: check.id,
  payload: { kind: "device" as const, status },
});

const unauthorized = (message: string) => new Unauthorized({ message });

/** Runs a promise as an effect whose rejections are defects, logged with their label. */
const run = <A>(label: string, fn: () => Promise<A>) =>
  Effect.tryPromise({ try: fn, catch: (cause) => cause }).pipe(
    Effect.catch((cause) =>
      Effect.logError(`devices: ${label} failed`, cause).pipe(Effect.andThen(Effect.die(cause))),
    ),
  );

export function makeDevices(deps: DevicesDeps): DevicesService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);
  const random = deps.random ?? cryptoRandom;
  const codes = enrolmentCodes(deps.kv, random);

  /** A new token for a device, and the columns that store it. */
  const issueToken = (now: Date) => {
    const token = newDeviceToken(random);

    return { token, tokenHash: hashSecret(token), tokenIssuedAt: now };
  };

  /**
   * The new token a check-in hands out, if any, and the columns that store it. A token older
   * than its rotation age is replaced, and the old one keeps a grace period. A check-in that
   * still comes with the replaced token never got the answer that carried the new one (a lost
   * response, or a retried run answered from storage): it gets another new token, and the token
   * it holds keeps working for a fresh grace period, so a lost response never locks it out.
   */
  const rotation = (
    row: Pick<DeviceRow, "tokenHash" | "tokenIssuedAt" | "previousTokenHash">,
    device: AgentDevice,
    now: Date,
  ) => {
    const grace = new Date(now.getTime() + DEVICE_TOKEN_GRACE_DAYS * DAY_MS);

    if (device.viaPreviousToken && row.previousTokenHash !== null) {
      const issued = issueToken(now);

      return {
        token: issued.token,
        columns: {
          tokenHash: issued.tokenHash,
          tokenIssuedAt: issued.tokenIssuedAt,
          previousTokenExpiresAt: grace,
        },
      };
    }

    const due =
      row.tokenHash !== null &&
      (row.tokenIssuedAt === null ||
        now.getTime() - row.tokenIssuedAt.getTime() >= DEVICE_TOKEN_ROTATE_DAYS * DAY_MS);

    if (!due) return null;

    const issued = issueToken(now);

    return {
      token: issued.token,
      columns: {
        tokenHash: issued.tokenHash,
        tokenIssuedAt: issued.tokenIssuedAt,
        previousTokenHash: row.tokenHash,
        previousTokenExpiresAt: grace,
      },
    };
  };

  return {
    list: (actor, query) =>
      read(actor, "list devices", async ({ tx, caller }) => {
        const rows = await tx.orm.public.Device.where({ workspaceId: caller.workspaceId })
          .orderBy((row) => row.createdAt.asc())
          .all();

        return rows
          .filter(
            (row) =>
              (query.person_id === undefined || row.personId === query.person_id) &&
              (query.status === undefined || row.status === query.status) &&
              (query.removed === "true" || row.removedAt === null),
          )
          .map(deviceInfo);
      }),

    startEnrolment: (actor, input) =>
      read(actor, "start device enrolment", async ({ tx, caller, now }) => {
        const { workspaceId, userId } = caller;

        const person = await tx.orm.public.Person.where({ workspaceId, userId })
          .where((row) => row.archivedAt.isNull())
          .first();

        if (!person || person.status === "left") throw notFound("person for you");

        const code = await codes.issue({
          workspaceId,
          personId: person.id,
          userId,
          challenge: input.code_challenge,
        });

        return {
          code,
          expires_at: new Date(now.getTime() + DEVICE_ENROLMENT_TTL_SECONDS * 1000).toISOString(),
          workspace: { id: workspaceId, name: await workspaceName(tx, workspaceId) },
        };
      }),

    remove: (actor, id) =>
      write(actor, "remove device", async ({ tx, caller, now, event }) => {
        const row = await deviceRow(tx, { workspaceId: caller.workspaceId, id });

        if (!row) throw notFound("device");

        const person = await tx.orm.public.Person.where({ id: row.personId }).first();

        if (!isManager(caller.role) && person?.userId !== caller.userId) {
          throw forbidden("Only the device's person, owners and admins can remove a device.");
        }

        if (row.removedAt !== null) return;

        await tx.orm.public.Device.where({ id }).update({
          removedAt: now,
          removedById: caller.userId,
          tokenHash: null,
          previousTokenHash: null,
          previousTokenExpiresAt: null,
          updatedAt: now,
        });

        // The device's check ends with it, and stays as the record of what it showed.
        const check = await writePersonCheck(tx, row, "expired", now, () =>
          deps.newId(ID_PREFIXES.person_check),
        );

        if (check.changed) await event(decided(check, "expired"));

        await event({
          type: "device.removed",
          subjectId: id,
          payload: {},
          dedupeKey: DEDUPE_KEYS.deviceRemoved(id, now),
        });
      }).pipe(Effect.map(txidOf)),

    enrol: (input) =>
      Effect.gen(function* () {
        const enrolment = yield* run("redeem enrolment code", () =>
          codes.redeem(input.code, input.code_verifier),
        );

        if (enrolment === null) return yield* unauthorized(INVALID_CODE);

        const now = deps.now();
        const facts = input.device;

        const enrolled = yield* run("enrol device", () =>
          deps.db.transaction(async (tx) => {
            const person = await personActive(tx, enrolment.workspaceId, enrolment.personId);

            if (!person || person.userId !== enrolment.userId) return null;

            const issued = issueToken(now);

            const values = {
              name: facts.name,
              hostname: facts.hostname,
              platform: facts.platform,
              osVersion: facts.os_version,
              hardwareModel: facts.hardware_model ?? null,
              serialNumber: facts.serial_number ?? null,
              agentVersion: facts.agent_version,
              tokenHash: issued.tokenHash,
              tokenIssuedAt: issued.tokenIssuedAt,
              previousTokenHash: null,
              previousTokenExpiresAt: null,
              removedAt: null,
              removedById: null,
              updatedAt: now,
            };

            // Enrolling the same device again for the same person reuses its row.
            const known = await tx.orm.public.Device.where({
              personId: person.id,
              deviceKey: facts.device_key,
            }).first();

            let id: string;

            if (known) {
              id = known.id;
              await tx.orm.public.Device.where({ id }).update(values);
            } else {
              id = deps.newId(ID_PREFIXES.device);
              await tx.orm.public.Device.create({
                ...values,
                id,
                workspaceId: enrolment.workspaceId,
                personId: person.id,
                deviceKey: facts.device_key,
                status: "unknown",
                checks: {},
              });
            }

            return {
              token: issued.token,
              device_id: id,
              expected_checks: expectedChecks(facts.platform),
              workspace: {
                id: enrolment.workspaceId,
                name: await workspaceName(tx, enrolment.workspaceId),
              },
              person: { name: person.name },
            };
          }),
        );

        if (enrolled === null) return yield* unauthorized(INVALID_CODE);

        return enrolled;
      }),

    authenticate: (token) =>
      Effect.gen(function* () {
        const hash = hashSecret(token);
        const now = deps.now();

        const device = yield* run("authenticate device", () =>
          deps.db.transaction(async (tx) => {
            const current = await tx.orm.public.Device.where({ tokenHash: hash }).first();

            const row =
              current ?? (await tx.orm.public.Device.where({ previousTokenHash: hash }).first());

            if (!row || row.removedAt !== null) return null;

            // The replaced token works only for its grace period.
            if (
              !current &&
              (row.previousTokenExpiresAt === null || row.previousTokenExpiresAt <= now)
            ) {
              return null;
            }

            if (!(await personActive(tx, row.workspaceId, row.personId))) return null;

            return {
              deviceId: row.id,
              workspaceId: row.workspaceId,
              personId: row.personId,
              viaPreviousToken: !current,
            };
          }),
        );

        if (device === null) return yield* unauthorized(INVALID_TOKEN);

        return device;
      }),

    checkIn: (device, input) =>
      run("check in", async () => {
        const now = deps.now();
        let recorded = false;

        const { result } = await transactWithTxid(deps.db, async (tx) => {
          const row = await deviceRow(tx, { workspaceId: device.workspaceId, id: device.deviceId });

          if (!row) throw new Error("The authenticated device is gone.");

          const platform = platformOf(row.platform);
          const expected = expectedChecks(platform);
          const issued = rotation(row, device, now);

          if (issued) await tx.orm.public.Device.where({ id: row.id }).update(issued.columns);

          // A retried check-in records nothing new and answers what the first one stored.
          if (row.lastRunId === input.run_id) {
            const stored: DeviceCheckedIn = {
              device_id: row.id,
              status: statusOf(row.status),
              checks: outcomesOf(row),
              next_check_in_seconds: DEVICE_CHECK_IN_SECONDS,
              expected_checks: expected,
            };

            return issued ? { ...stored, token: issued.token } : stored;
          }

          const osVersion = input.os_version ?? row.osVersion;
          const checks = verdictOf(input.checks, platform, osVersion, now);
          const status = overallStatus(checks);
          const { results, details } = storedJson(checks);

          await tx.orm.public.Device.where({ id: row.id }).update({
            osVersion,
            agentVersion: input.agent_version,
            status,
            checks: results,
            checkDetails: details,
            lastRunId: input.run_id,
            lastCheckInAt: now,
            updatedAt: now,
          });

          const checkStatus = personCheckStatus(status);

          const personCheck = await writePersonCheck(tx, row, checkStatus, now, () =>
            deps.newId(ID_PREFIXES.person_check),
          );

          if (personCheck.changed) {
            await deps.hub.record(tx, {
              workspaceId: row.workspaceId,
              ...decided(personCheck, checkStatus),
            });
          }

          await deps.hub.record(tx, {
            workspaceId: row.workspaceId,
            type: "device.checked",
            subjectId: row.id,
            payload: { compliant: status === "pass" ? "yes" : "no" },
            dedupeKey: DEDUPE_KEYS.deviceCheckIn(row.id, input.run_id),
          });
          recorded = true;

          const answer: DeviceCheckedIn = {
            device_id: row.id,
            status,
            checks: checks.map((check) => ({
              kind: check.kind,
              status: check.status,
              reason: check.reason,
              observed_at: check.observedAt.toISOString(),
            })),
            next_check_in_seconds: DEVICE_CHECK_IN_SECONDS,
            expected_checks: expected,
          };

          return issued ? { ...answer, token: issued.token } : answer;
        });

        if (recorded) deps.hub.wake();

        return result;
      }),

    me: (device) =>
      run("read device", () =>
        deps.db.transaction(async (tx) => {
          const row = await deviceRow(tx, { workspaceId: device.workspaceId, id: device.deviceId });
          const person = await tx.orm.public.Person.where({ id: device.personId }).first();

          if (!row || !person) throw new Error("The authenticated device is gone.");

          return {
            device: {
              id: row.id,
              name: row.name,
              hostname: row.hostname,
              platform: platformOf(row.platform),
              os_version: row.osVersion,
              agent_version: row.agentVersion,
            },
            workspace: { name: await workspaceName(tx, row.workspaceId) },
            person: { name: person.name },
            status: statusOf(row.status),
            checks: outcomesOf(row),
          };
        }),
      ),
  };
}
