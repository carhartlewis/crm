import { type DeviceState, isDeviceCheckKind } from "@comp/compliance/adapters";
import {
  DEVICE_CHECK_KINDS,
  DEVICE_PLATFORMS,
  DeviceChecks,
  isOneOf,
  PERSON_STATUSES,
} from "@comp/core/compliance";
import { Option, Schema } from "effect";
import type { DbTx } from "../../platform/txid.ts";
import { expectedChecks } from "./verdict.ts";

/**
 * How the hub reads the `device` source kind (spec 9.6): one fleet source per check kind, whose
 * state is every device of the workspace that is not removed, with its person's status and its
 * newest result of that kind. `hub/sources.ts` adds it to `pgSourceReaders` as `device`.
 */

const decodeChecks = Schema.decodeUnknownOption(DeviceChecks);

export const deviceSourceReaders = {
  device: {
    sources: async (_tx: DbTx, _workspaceId: string): Promise<readonly string[]> =>
      DEVICE_CHECK_KINDS,
    read: async (tx: DbTx, workspaceId: string, sourceId: string): Promise<DeviceState | null> => {
      if (!isDeviceCheckKind(sourceId)) return null;

      const rows = await tx.orm.public.Device.where({ workspaceId })
        .where((row) => row.removedAt.isNull())
        .select("id", "personId", "platform", "checks", "lastCheckInAt")
        .all();

      const people =
        rows.length === 0
          ? []
          : await tx.orm.public.Person.where({ workspaceId })
              .where((row) => row.id.in(rows.map((device) => device.personId)))
              .select("id", "status", "archivedAt")
              .all();

      return {
        kind: sourceId,
        devices: rows.map((row) => {
          const person = people.find((candidate) => candidate.id === row.personId);
          const checks = Option.getOrNull(decodeChecks(row.checks));

          return {
            id: row.id,
            // An archived person has left every scope.
            personStatus:
              person && person.archivedAt === null && isOneOf(PERSON_STATUSES, person.status)
                ? person.status
                : "left",
            expected: isOneOf(DEVICE_PLATFORMS, row.platform)
              ? expectedChecks(row.platform).includes(sourceId)
              : false,
            lastCheckInAt: row.lastCheckInAt,
            status: checks?.[sourceId]?.status ?? null,
          };
        }),
      };
    },
  },
};
