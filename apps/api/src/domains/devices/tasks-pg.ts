import {
  DEVICE_CHECK_KINDS,
  DeviceChecks,
  isOneOf,
  PERSON_STATUSES,
  type DeviceCheckStatus,
} from "@comp/core/compliance";
import {
  type DeviceTaskFacts,
  type DeviceTaskOp,
  planDeviceChecks,
  planDeviceReturn,
} from "@comp/compliance/adapters";
import { openedAt } from "@comp/compliance/tasks";
import type { HubEvent } from "@comp/core/events";
import { Effect, Option, Schema } from "effect";
import { workspaceOwner } from "../compliance/context-pg.ts";
import { openItems } from "../hub/writers/tasks-pg.ts";
import { type StoreError, storeCall } from "../../platform/failures.ts";
import type { DbTx } from "../../platform/txid.ts";

/**
 * The device adapter's task rules over current rows (spec 8.4.1, 9.6): Device check and Device
 * return, for the `tasks` listener. A device event plans its device; `person.updated` plans every
 * device of the person. Each plan runs under the person's lock, the one `tasks` takes for person
 * events, so a device's and its person's events plan one after the other.
 */

const decodeChecks = Schema.decodeUnknownOption(DeviceChecks);

type DeviceRow = NonNullable<Awaited<ReturnType<typeof readDeviceRow>>>;

const readDeviceRow = (tx: DbTx, workspaceId: string, id: string) =>
  tx.orm.public.Device.where({ workspaceId, id }).first();

const readDevice = (tx: DbTx, workspaceId: string, id: string) =>
  storeCall("devices.taskDevice", () => readDeviceRow(tx, workspaceId, id));

const devicesWhere = (tx: DbTx, where: { workspaceId: string; personId?: string }) =>
  storeCall("devices.taskDevices", () =>
    tx.orm.public.Device.where(where)
      .orderBy((row) => row.createdAt.asc())
      .all(),
  );

/** The device's person and manager and the workspace owner, as the rules read them. */
const peopleOf = (tx: DbTx, workspaceId: string, device: DeviceRow) =>
  storeCall("devices.taskPeople", async () => {
    const person = await tx.orm.public.Person.where({ workspaceId, id: device.personId }).first();

    if (!person) return null;

    const manager = person.managerPersonId
      ? await tx.orm.public.Person.where({ workspaceId, id: person.managerPersonId }).first()
      : null;

    return { person, manager, owner: await workspaceOwner(tx, workspaceId) };
  });

const factsOf = Effect.fnUntraced(function* (tx: DbTx, workspaceId: string, device: DeviceRow) {
  const people = yield* peopleOf(tx, workspaceId, device);

  if (!people) return null;

  const { person, manager, owner } = people;

  // The device's open items (ADR 0059), with when each opened.
  const open = (yield* openItems(tx, workspaceId)).filter(
    (item) =>
      (item.ref.startsWith("device:") || item.ref.startsWith("device_return:")) &&
      item.ref.split(":")[1] === device.id,
  );

  const stored = Option.getOrNull(decodeChecks(device.checks));
  const checks: Partial<Record<(typeof DEVICE_CHECK_KINDS)[number], DeviceCheckStatus>> = {};

  for (const kind of DEVICE_CHECK_KINDS) {
    const status = stored?.[kind]?.status;

    if (status) checks[kind] = status;
  }

  const facts: DeviceTaskFacts = {
    device: {
      id: device.id,
      name: device.name,
      removed: device.removedAt !== null,
      enrolledAt: device.createdAt,
      lastCheckInAt: device.lastCheckInAt,
      checks,
    },
    person: {
      id: person.id,
      name: person.name,
      // An archived person has left every scope.
      status:
        person.archivedAt === null && isOneOf(PERSON_STATUSES, person.status)
          ? person.status
          : "left",
      leftAt: person.leftAt,
      userId: person.userId,
      managerUserId: manager?.userId ?? null,
    },
    openSince: Object.fromEntries(open.map((item) => [item.ref, openedAt(item)])),
    workspaceOwnerUserId: owner,
  };

  return facts;
});

const planDevice = Effect.fnUntraced(function* (
  tx: DbTx,
  workspaceId: string,
  now: Date,
  device: DeviceRow,
) {
  const facts = yield* factsOf(tx, workspaceId, device);

  return facts ? [...planDeviceChecks(facts, now), ...planDeviceReturn(facts)] : [];
});

/** Plans each device in order, one after another. */
const planDevices = (tx: DbTx, workspaceId: string, now: Date, devices: readonly DeviceRow[]) =>
  Effect.forEach(devices, (device) => planDevice(tx, workspaceId, now, device)).pipe(
    Effect.map((plans): readonly DeviceTaskOp[] => plans.flat()),
  );

export interface DeviceTaskCtx {
  readonly tx: DbTx;
  readonly workspaceId: string;
  readonly now: Date;
  /** Takes the `tasks` listener's lock of one subject, such as `person:<id>`. */
  readonly lock: (subject: string) => Effect.Effect<void, StoreError>;
}

/** The device task operations of one event; none for an event the rules do not list. */
export const deviceTaskOps = Effect.fn("DeviceTasks.ops")(function* (
  ctx: DeviceTaskCtx,
  event: HubEvent,
): Effect.fn.Return<readonly DeviceTaskOp[], StoreError> {
  const { tx, workspaceId, now } = ctx;

  switch (event.type) {
    case "device.checked":
    case "device.removed":
    case "device.stale": {
      // A device's person never changes, so it is read before the person's lock.
      const device = yield* readDevice(tx, workspaceId, event.subjectId);

      if (!device) return [];

      yield* ctx.lock(`person:${device.personId}`);

      // Read again under the lock: a check-in may have committed in between.
      const current = yield* readDevice(tx, workspaceId, event.subjectId);

      return current ? yield* planDevice(tx, workspaceId, now, current) : [];
    }

    case "person.updated": {
      yield* ctx.lock(`person:${event.subjectId}`);

      const devices = yield* devicesWhere(tx, { workspaceId, personId: event.subjectId });

      return yield* planDevices(tx, workspaceId, now, devices);
    }

    default:
      return [];
  }
});

/** Every device's rules over current rows, for the `tasks` listener's reconcile. */
export const deviceReconcileOps = Effect.fn("DeviceTasks.reconcile")(function* (
  tx: DbTx,
  workspaceId: string,
  now: Date,
): Effect.fn.Return<readonly DeviceTaskOp[], StoreError> {
  return yield* planDevices(tx, workspaceId, now, yield* devicesWhere(tx, { workspaceId }));
});
