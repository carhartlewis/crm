import { DEVICE_CHECK_KINDS, DEVICE_STALE_DAYS, type DeviceCheckKind } from "@comp/core/compliance";
import { isChallenge } from "../device-connect.ts";
import type { Device, Person } from "./rows.ts";

/**
 * Device rules for the People page, the person sheet and the device sheet (spec 9.6), and the
 * pairing code of a hand enrolment. Pure, so tested.
 */

const DAY_MS = 86_400_000;

/** What a device shows as a whole. */
export type DeviceState = "pass" | "fail" | "unknown" | "stale" | "removed";

/**
 * A device that has checked in, but not for `DEVICE_STALE_DAYS`: the clock emits `device.stale`
 * then, and the fleet stops counting it as passing. A device that never checked in is waiting,
 * not stale.
 */
export function isStale(device: Pick<Device, "removed_at" | "last_check_in_at">, now: Date) {
  return (
    device.removed_at === null &&
    device.last_check_in_at !== null &&
    now.getTime() - new Date(device.last_check_in_at).getTime() >= DEVICE_STALE_DAYS * DAY_MS
  );
}

export function deviceState(
  device: Pick<Device, "removed_at" | "last_check_in_at" | "status">,
  now: Date,
): DeviceState {
  if (device.removed_at !== null) return "removed";

  if (isStale(device, now)) return "stale";

  return device.status === "pass" || device.status === "fail" ? device.status : "unknown";
}

/** One stored check of a device, in the catalog's order. */
export interface DeviceCheckRow {
  readonly kind: DeviceCheckKind;
  readonly status: string;
  readonly reason: string | null;
  readonly observed_at: string;
}

/** The device's checks in catalog order; a kind it was never asked for is left out. */
export function deviceCheckRows(device: Pick<Device, "checks">): readonly DeviceCheckRow[] {
  return DEVICE_CHECK_KINDS.flatMap((kind) => {
    const result = device.checks[kind];

    return result
      ? [{ kind, status: result.status, reason: result.reason, observed_at: result.observed_at }]
      : [];
  });
}

/** "5 of 6": the checks that passed at the newest check-in, of all its checks. */
export function checkTally(device: Pick<Device, "checks">) {
  const rows = deviceCheckRows(device);

  return { passed: rows.filter((row) => row.status === "pass").length, all: rows.length };
}

/** Devices still enrolled: removed ones stay as rows but leave every list but the person's own. */
export const activeDevices = <D extends Pick<Device, "removed_at">>(devices: readonly D[]) =>
  devices.filter((device) => device.removed_at === null);

/** A person's devices: enrolled ones first, newest check-in first, then removed ones. */
export function personDevices<
  D extends Pick<Device, "person_id" | "removed_at" | "last_check_in_at" | "created_at">,
>(devices: readonly D[], personId: string): readonly D[] {
  const at = (device: D) => device.removed_at ?? device.last_check_in_at ?? device.created_at;

  return devices
    .filter((device) => device.person_id === personId)
    .toSorted(
      (left, right) =>
        Number(left.removed_at !== null) - Number(right.removed_at !== null) ||
        at(right).localeCompare(at(left)),
    );
}

/** The viewer's own person in the workspace, which their enrolled devices belong to. */
export const ownPerson = <P extends Pick<Person, "user_id" | "archived_at">>(
  people: readonly P[],
  userId: string,
) => people.find((person) => person.user_id === userId && person.archived_at === null);

/** The device's person, owners and admins remove an enrolled device. */
export function canRemoveDevice(args: {
  readonly device: Pick<Device, "removed_at" | "person_id">;
  readonly viewer: Pick<Person, "id"> | undefined;
  readonly manager: boolean;
}) {
  return (
    args.device.removed_at === null && (args.manager || args.viewer?.id === args.device.person_id)
  );
}

/**
 * The device a hub task is about, from its subject ref: the Device check rule's
 * `device:<deviceId>:<checkKind>` and the Device return rule's `device_return:<deviceId>`
 * (spec 8.4.1).
 */
export function taskDeviceId(subjectRef: string | null) {
  const [rule, id] = subjectRef?.split(":") ?? [];

  return (rule === "device" || rule === "device_return") && id ? id : null;
}

/** A pairing code pasted from the agent: its PKCE challenge, without spaces. */
export function pairingChallenge(value: string) {
  const challenge = value.replace(/\s+/g, "");

  return isChallenge(challenge) ? challenge : null;
}

/** The pairing code field's error, or none. */
export function pairingError(value: string) {
  if (!value.trim()) return "Paste the pairing code the agent shows.";

  return pairingChallenge(value)
    ? undefined
    : "That isn't a pairing code. Copy it from the agent again.";
}
