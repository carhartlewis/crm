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
import type { HubEvent } from "@comp/core/events";
import { Option, Schema } from "effect";
import { workspaceOwner } from "../compliance/context.ts";
import type { DbTx } from "../txid.ts";

/**
 * The device adapter's task rules over current rows (spec 8.4.1, 9.6): Device check and Device
 * return, for the `tasks` listener. A device event plans its device; `person.updated` plans every
 * device of the person. Each plan runs under the person's lock, the one `tasks` takes for person
 * events, so a device's and its person's events plan one after the other.
 */

/** The producer of the tasks the `tasks` listener opens (`HUB_TASK_PRODUCER`). */
const PRODUCER = "hub:tasks";

const decodeChecks = Schema.decodeUnknownOption(DeviceChecks);

type DeviceRow = NonNullable<Awaited<ReturnType<typeof readDevice>>>;

const readDevice = (tx: DbTx, workspaceId: string, id: string) =>
  tx.orm.public.Device.where({ workspaceId, id }).first();

async function factsOf(tx: DbTx, workspaceId: string, device: DeviceRow) {
  const person = await tx.orm.public.Person.where({ workspaceId, id: device.personId }).first();

  if (!person) return null;

  const manager = person.managerPersonId
    ? await tx.orm.public.Person.where({ workspaceId, id: person.managerPersonId }).first()
    : null;

  const open = await tx.orm.public.Task.where({ workspaceId, producer: PRODUCER })
    .where((row) => row.subjectRef.like(`device%:${device.id}%`))
    .where((row) => row.status.in(["open", "in_progress"]))
    .select("subjectRef", "createdAt")
    .all();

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
    openSince: Object.fromEntries(
      open.flatMap((task) => (task.subjectRef ? [[task.subjectRef, task.createdAt]] : [])),
    ),
    workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
  };

  return facts;
}

async function planDevice(tx: DbTx, workspaceId: string, now: Date, device: DeviceRow) {
  const facts = await factsOf(tx, workspaceId, device);

  return facts ? [...planDeviceChecks(facts, now), ...planDeviceReturn(facts)] : [];
}

export interface DeviceTaskCtx {
  readonly tx: DbTx;
  readonly workspaceId: string;
  readonly now: Date;
  /** Takes the `tasks` listener's lock of one subject, such as `person:<id>`. */
  readonly lock: (subject: string) => Promise<void>;
}

/** The device task operations of one event; none for an event the rules do not list. */
export async function deviceTaskOps(
  ctx: DeviceTaskCtx,
  event: HubEvent,
): Promise<readonly DeviceTaskOp[]> {
  const { tx, workspaceId, now } = ctx;

  switch (event.type) {
    case "device.checked":
    case "device.removed":
    case "device.stale": {
      // A device's person never changes, so it is read before the person's lock.
      const device = await readDevice(tx, workspaceId, event.subjectId);

      if (!device) return [];

      await ctx.lock(`person:${device.personId}`);

      // Read again under the lock: a check-in may have committed in between.
      const current = await readDevice(tx, workspaceId, event.subjectId);

      return current ? planDevice(tx, workspaceId, now, current) : [];
    }

    case "person.updated": {
      await ctx.lock(`person:${event.subjectId}`);

      const devices = await tx.orm.public.Device.where({ workspaceId, personId: event.subjectId })
        .orderBy((row) => row.createdAt.asc())
        .all();

      const ops: DeviceTaskOp[] = [];

      for (const device of devices) {
        // oxlint-disable-next-line no-await-in-loop -- reads, one device after another.
        ops.push(...(await planDevice(tx, workspaceId, now, device)));
      }

      return ops;
    }

    default:
      return [];
  }
}

/** Every device's rules over current rows, for the `tasks` listener's reconcile. */
export async function deviceReconcileOps(
  tx: DbTx,
  workspaceId: string,
  now: Date,
): Promise<readonly DeviceTaskOp[]> {
  const devices = await tx.orm.public.Device.where({ workspaceId })
    .orderBy((row) => row.createdAt.asc())
    .all();

  const ops: DeviceTaskOp[] = [];

  for (const device of devices) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one device after another.
    ops.push(...(await planDevice(tx, workspaceId, now, device)));
  }

  return ops;
}
