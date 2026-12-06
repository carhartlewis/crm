import { DEVICE_ENROLMENT_TTL_SECONDS } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES } from "@comp/core/ids";
import type { Kv } from "@comp/core/kv";
import { forbidden, isManager, notFound } from "../compliance/context.ts";
import { type ComplianceDeps, complianceRead, complianceWrite } from "../compliance/context-pg.ts";
import { storeCall } from "../../platform/failures.ts";
import {
  authenticateDevice,
  checkInDevice,
  enrolDevice,
  readAgentDevice,
} from "./device-agent-pg.ts";
import { decided, deviceInfo } from "./device-info.ts";
import { deviceRow, workspaceName, writePersonCheck } from "./device-rows-pg.ts";
import type { DevicesStoreService } from "./devices-store.ts";
import { enrolmentCodes } from "./enrolment-codes-adapter.ts";
import { cryptoRandom, type RandomBytes } from "./tokens.ts";

/**
 * The Postgres adapter of `DevicesStore`, with enrolment codes in KV (spec 9.6): the members'
 * calls run as compliance reads and writes, the agent's in `device-agent-pg.ts`.
 */
export function pgDevicesStore(
  deps: ComplianceDeps,
  kv: Kv,
  random: RandomBytes = cryptoRandom,
): DevicesStoreService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);
  const codes = enrolmentCodes(kv, random);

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
      }),

    redeemCode: (code, verifier) =>
      storeCall("devices.redeemCode", () => codes.redeem(code, verifier)),

    enrol: (enrolment, facts, now) => enrolDevice(deps, random, enrolment, facts, now),

    authenticate: (tokenHash, now) => authenticateDevice(deps, tokenHash, now),

    checkIn: (device, input, now) => checkInDevice(deps, random, device, input, now),

    me: (device) => readAgentDevice(deps, device),
  };
}
