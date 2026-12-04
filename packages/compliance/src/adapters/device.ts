import {
  DEVICE_CHECK_KINDS,
  DEVICE_STALE_DAYS,
  type DeviceCheckKind,
  type DeviceCheckStatus,
  type PersonStatus,
  type TaskPriority,
} from "@comp/core/compliance";
import type { EventType } from "@comp/core/events";
import { addDays } from "../state.ts";
import { TASK_RULES, type TaskDraft } from "../tasks.ts";
import {
  iso,
  mediumFail,
  type SignalAdapter,
  type SignalDraft,
  summary,
  versionHash,
  voidDraft,
} from "./types.ts";

/**
 * The `device` rule adapter (spec 9.6): one fleet source per workspace and check kind
 * (`source_id = <kind>`), so one signal per workspace, kind and control. It passes when every
 * active device of an active person passed the check at its newest check-in within 7 days. Its
 * task rules open one task per device and check kind that does not pass, and one per device to
 * collect when its person leaves; the Fail signal rule leaves device signals out.
 */

/** The SCF controls (2026.3) each check kind proves. */
export const DEVICE_CONTROLS: Readonly<Record<DeviceCheckKind, readonly string[]>> = {
  disk_encryption: ["CRY-07.1", "MDM-04"],
  screen_lock: ["CFG-04.3"],
  firewall: ["END-07"],
  antivirus: ["END-04"],
  os_up_to_date: ["VPM-08"],
  password_policy: ["IAC-15"],
};

/** What a member reads for each check kind. */
export const DEVICE_CHECK_LABELS: Readonly<Record<DeviceCheckKind, string>> = {
  disk_encryption: "disk encryption",
  screen_lock: "screen lock",
  firewall: "firewall",
  antivirus: "antivirus",
  os_up_to_date: "operating system updates",
  password_policy: "password policy",
};

export const isDeviceCheckKind = (value: string): value is DeviceCheckKind =>
  DEVICE_CHECK_KINDS.some((kind) => kind === value);

/** Whether a device has checked in within `DEVICE_STALE_DAYS` of `now`. */
export function isFresh(lastCheckInAt: Date | null, now: Date) {
  return lastCheckInAt !== null && addDays(lastCheckInAt, DEVICE_STALE_DAYS) > now;
}

/** People whose devices count in the fleet: those who are joining or active. */
export const inFleetScope = (status: PersonStatus) => status === "joining" || status === "active";

export interface DeviceState {
  /** The source id. */
  readonly kind: DeviceCheckKind;
  /** The workspace's devices that are not removed, with their person's status. */
  readonly devices: readonly {
    readonly id: string;
    readonly personStatus: PersonStatus;
    /** Whether the device's platform has a rule for this kind. */
    readonly expected: boolean;
    readonly lastCheckInAt: Date | null;
    /** The kind's result at the newest check-in; null when it never reported one. */
    readonly status: DeviceCheckStatus | null;
  }[];
}

export function deviceSignals(state: DeviceState, now: Date): readonly SignalDraft[] {
  const controls = DEVICE_CONTROLS[state.kind];
  const label = DEVICE_CHECK_LABELS[state.kind];

  const scope = state.devices
    .filter((device) => device.expected && inFleetScope(device.personStatus))
    .toSorted((a, b) => a.id.localeCompare(b.id));

  if (scope.length === 0) return controls.map((control) => voidDraft(control));

  const failing = scope.filter(
    (device) => device.status !== "pass" || !isFresh(device.lastCheckInAt, now),
  );

  if (failing.length > 0) {
    const version = `fail:${versionHash(failing.map((device) => device.id))}`;

    return controls.map((control) => mediumFail(control, version));
  }

  const newest = scope
    .flatMap((device) => (device.lastCheckInAt ? [device.lastCheckInAt] : []))
    .reduce<Date | null>((max, date) => (max === null || date > max ? date : max), null);

  // The fleet, not its check-in times: a new check-in refreshes the details, never the proof.
  const sourceVersion = `pass:${versionHash(scope.map((device) => device.id))}`;
  const devices = scope.length === 1 ? "1 device passes" : `${scope.length} devices pass`;

  return controls.map(
    (control): SignalDraft => ({
      scfControlId: control,
      outcome: "pass",
      severity: null,
      fixBy: null,
      riskAcceptanceId: null,
      proof: {
        summary: summary(`${devices} the ${label} check.`),
        details: {
          kind: state.kind,
          devices: scope.length,
          deviceIds: scope.map((device) => device.id),
          newestCheckInAt: iso(newest),
        },
        validUntil: null,
      },
      sourceVersion,
    }),
  );
}

// ─── Task rules (8.4.1) ──────────────────────────────────────────────────────────────────────

export type DeviceTaskRuleId = "device_check" | "device_return";

export const DEVICE_TASK_RULES = {
  device_check: TASK_RULES.device_check,
  device_return: TASK_RULES.device_return,
} as const;

/** A task operation of a device rule: `TaskOp` with the device rule ids. */
export type DeviceTaskOp =
  | {
      readonly op: "ensure";
      readonly task: Omit<TaskDraft, "rule"> & { readonly rule: DeviceTaskRuleId };
    }
  | { readonly op: "close"; readonly rule: DeviceTaskRuleId; readonly subjectRef: string };

/** Days a person has to fix a failing check (8.4.1). */
export const DEVICE_CHECK_DAYS = 14;

/** The kind of a Device check task for a device that stopped checking in. */
export const STALE_CHECK = "check_in";

export const deviceCheckRef = (deviceId: string, kind: DeviceCheckKind | typeof STALE_CHECK) =>
  `device:${deviceId}:${kind}`;

export const deviceReturnRef = (deviceId: string) => `device_return:${deviceId}`;

export interface DeviceTaskFacts {
  readonly device: {
    readonly id: string;
    readonly name: string;
    readonly removed: boolean;
    /** When it was enrolled: a device that never checks in goes stale 7 days after it. */
    readonly enrolledAt: Date;
    readonly lastCheckInAt: Date | null;
    /** The newest result of each kind the device reports: every kind its platform expects. */
    readonly checks: Partial<Readonly<Record<DeviceCheckKind, DeviceCheckStatus>>>;
  };
  readonly person: {
    readonly id: string;
    readonly name: string;
    /** Archived people count as `left`. */
    readonly status: PersonStatus;
    readonly leftAt: Date | null;
    /** The person's member account. */
    readonly userId: string | null;
    /** The member account of the person's manager. */
    readonly managerUserId: string | null;
  };
  /** When the open task of a subject ref opened, so a check-in never moves its due date. */
  readonly openSince: Readonly<Record<string, Date>>;
  readonly workspaceOwnerUserId: string | null;
}

const close = (rule: DeviceTaskRuleId, subjectRef: string): DeviceTaskOp => ({
  op: "close",
  rule,
  subjectRef,
});

function ensure(
  rule: DeviceTaskRuleId,
  subjectRef: string,
  fields: {
    readonly title: string;
    readonly closesWhen: string;
    readonly assigneeUserId: string | null;
    readonly dueAt: Date | null;
    readonly priority: TaskPriority;
    readonly personId: string;
  },
): DeviceTaskOp {
  const { personId, ...task } = fields;

  return { op: "ensure", task: { ...task, rule, subjectRef, links: { personId } } };
}

/**
 * The Device check rule: one task per device and check kind that does not pass (a fail, or a
 * result the API could not verify or the agent did not report: the fleet signal fails on both),
 * and one for a device that has not checked in for 7 days, or not once in the 7 days since it
 * was enrolled. For the person's member account, else their manager, due 14 days after the task
 * opened. A check-in that passes the kind, the device's removal or its person leaving closes it.
 */
export function planDeviceChecks(facts: DeviceTaskFacts, now: Date): readonly DeviceTaskOp[] {
  const { device, person } = facts;
  const active = !device.removed && person.status !== "left";
  const assigneeUserId = person.userId ?? person.managerUserId;
  const dueAt = (ref: string) => addDays(facts.openSince[ref] ?? now, DEVICE_CHECK_DAYS);

  const kinds = DEVICE_CHECK_KINDS.map((kind): DeviceTaskOp => {
    const subjectRef = deviceCheckRef(device.id, kind);
    const status = device.checks[kind];

    if (!active || status === undefined || status === "pass") {
      return close("device_check", subjectRef);
    }

    const label = DEVICE_CHECK_LABELS[kind];

    return ensure("device_check", subjectRef, {
      title:
        status === "fail"
          ? `Turn on ${label} on ${device.name}`
          : `Check ${label} on ${device.name}`,
      closesWhen: "Closes when the device checks in and passes this check.",
      assigneeUserId,
      dueAt: dueAt(subjectRef),
      priority: "normal",
      personId: person.id,
    });
  });

  const staleRef = deviceCheckRef(device.id, STALE_CHECK);
  const stale = active && !isFresh(device.lastCheckInAt ?? device.enrolledAt, now);

  return [
    ...kinds,
    stale
      ? ensure("device_check", staleRef, {
          title:
            device.lastCheckInAt === null
              ? `Get ${device.name} checking in`
              : `Get ${device.name} checking in again`,
          closesWhen: "Closes when the device checks in, or when it is removed.",
          assigneeUserId,
          dueAt: dueAt(staleRef),
          priority: "normal",
          personId: person.id,
        })
      : close("device_check", staleRef),
  ];
}

/**
 * The Device return rule: when a person is leaving or has left, one task per device that is not
 * removed, for their manager, else the workspace owner, due on the leaving date. Removing the
 * device closes it.
 */
export function planDeviceReturn(facts: DeviceTaskFacts): readonly DeviceTaskOp[] {
  const { device, person } = facts;
  const subjectRef = deviceReturnRef(device.id);
  const leaving = person.status === "leaving" || person.status === "left";

  if (device.removed || !leaving) return [close("device_return", subjectRef)];

  return [
    ensure("device_return", subjectRef, {
      title: `Collect or wipe ${device.name}`,
      closesWhen: "Closes when the device is removed.",
      assigneeUserId: person.managerUserId ?? facts.workspaceOwnerUserId,
      dueAt: person.leftAt,
      priority: "normal",
      personId: person.id,
    }),
  ];
}

// ─── The adapter ─────────────────────────────────────────────────────────────────────────────

// A device event can change every kind's fleet signal: the device joins, leaves or goes stale. A
// person who leaves takes their devices out of the fleet.
const DEVICE_EVENTS: readonly EventType[] = [
  "device.checked",
  "device.removed",
  "device.stale",
  "person.updated",
];

export const deviceAdapter: SignalAdapter<"device", DeviceState> = {
  kind: "device",
  events: DEVICE_EVENTS,
  sourcesOf: (event) => (DEVICE_EVENTS.includes(event.type) ? DEVICE_CHECK_KINDS : []),
  links: {
    by: "rule",
    controls: DEVICE_CHECK_KINDS.flatMap((kind) => DEVICE_CONTROLS[kind]),
  },
  signals: deviceSignals,
  tasks: [DEVICE_TASK_RULES.device_check, DEVICE_TASK_RULES.device_return],
  // `last_check_in_at`, or `created_at` for a device that never checked in.
  clock: [
    {
      table: "device",
      column: "last_check_in_at",
      event: "device.stale",
      offsetsDays: [DEVICE_STALE_DAYS],
    },
  ],
};
