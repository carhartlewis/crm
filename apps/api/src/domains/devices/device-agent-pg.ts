import type { DeviceCheckedIn, DeviceCheckIn, EnrolDevice } from "@comp/core/api";
import { DEVICE_CHECK_IN_SECONDS } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import type { ComplianceDeps } from "../compliance/context-pg.ts";
import { storeCall } from "../../platform/failures.ts";
import { transactWithTxid } from "../../platform/txid.ts";
import type { AgentDevice } from "./devices.ts";
import {
  decided,
  outcomesOf,
  personCheckStatus,
  platformOf,
  statusOf,
  storedJson,
} from "./device-info.ts";
import { deviceRow, personActive, workspaceName, writePersonCheck } from "./device-rows-pg.ts";
import type { Enrolment } from "./enrolment-codes-adapter.ts";
import { issueToken, rotation } from "./rotation.ts";
import type { RandomBytes } from "./tokens.ts";
import { expectedChecks, overallStatus, verdictOf } from "./verdict.ts";

/**
 * The device agent's side of the `DevicesStore` adapter (spec 9.6): enrol with a redeemed code,
 * authenticate a token, check in and read the device back. A device that a valid token named
 * but that is gone by the time of the call is a defect.
 */

/** The device of a redeemed enrolment, with a new token; null when its person may not enrol. */
export const enrolDevice = (
  deps: ComplianceDeps,
  random: RandomBytes,
  enrolment: Enrolment,
  facts: (typeof EnrolDevice.Type)["device"],
  now: Date,
) =>
  storeCall("devices.enrol", () =>
    deps.db.transaction(async (tx) => {
      const person = await personActive(tx, enrolment.workspaceId, enrolment.personId);

      if (!person || person.userId !== enrolment.userId) return null;

      const issued = issueToken(random, now);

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

/** The device a token hash names, or null; the replaced token works only for its grace period. */
export const authenticateDevice = (deps: ComplianceDeps, hash: string, now: Date) =>
  storeCall("devices.authenticate", () =>
    deps.db.transaction(async (tx): Promise<AgentDevice | null> => {
      const current = await tx.orm.public.Device.where({ tokenHash: hash }).first();

      const row =
        current ?? (await tx.orm.public.Device.where({ previousTokenHash: hash }).first());

      if (!row || row.removedAt !== null) return null;

      if (!current && (row.previousTokenExpiresAt === null || row.previousTokenExpiresAt <= now)) {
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

/**
 * One check-in: the whole expected set, the person's `device` check and one `device.checked`
 * per run. A retried run records nothing new and answers what the first one stored.
 */
export const checkInDevice = (
  deps: ComplianceDeps,
  random: RandomBytes,
  device: AgentDevice,
  input: DeviceCheckIn,
  now: Date,
) =>
  storeCall("devices.checkIn", async () => {
    let recorded = false;

    const { result } = await transactWithTxid(deps.db, async (tx) => {
      const row = await deviceRow(tx, { workspaceId: device.workspaceId, id: device.deviceId });

      if (!row) throw new Error("The authenticated device is gone.");

      const platform = platformOf(row.platform);
      const expected = expectedChecks(platform);
      const issued = rotation(row, device, now, random);

      if (issued) await tx.orm.public.Device.where({ id: row.id }).update(issued.columns);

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
  });

/** The device, its workspace and person, and its stored checks, as its agent sees them. */
export const readAgentDevice = (deps: ComplianceDeps, device: AgentDevice) =>
  storeCall("devices.me", () =>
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
  );
