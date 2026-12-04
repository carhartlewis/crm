import { describe, expect, test } from "bun:test";
import { DEVICE_CHECK_KINDS } from "@comp/core/compliance";
import { EVENT_TYPES, type HubEvent } from "@comp/core/events";
import { addDays } from "../state.ts";
import { FAIL_SIGNAL_EXCLUDED, planFailSignal } from "../tasks.ts";
import {
  DEVICE_CONTROLS,
  DEVICE_TASK_RULES,
  type DeviceState,
  type DeviceTaskFacts,
  type DeviceTaskOp,
  deviceAdapter,
  deviceCheckRef,
  deviceReturnRef,
  deviceSignals,
  planDeviceChecks,
  planDeviceReturn,
} from "./device.ts";

const now = new Date("2026-12-03T12:00:00.000Z");
const hours = (count: number) => new Date(now.getTime() + count * 3_600_000);

function event(
  type: "device.checked" | "device.removed" | "device.stale" | "person.updated",
): HubEvent {
  const base = {
    id: "evt",
    workspaceId: "wsp_1",
    subjectId: "dev_1",
    actorUserId: null,
    occurredAt: now,
    depth: 0,
  };

  if (type === "device.checked") return { ...base, type, payload: { compliant: "no" } };

  if (type === "person.updated") return { ...base, type, payload: { status: "left" } };

  return { ...base, type, payload: {} };
}

type FleetDevice = DeviceState["devices"][number];

const device = (id: string, change: Partial<FleetDevice> = {}): FleetDevice => ({
  id,
  personStatus: "active",
  expected: true,
  lastCheckInAt: hours(-1),
  status: "pass",
  ...change,
});

const outcomes = (state: DeviceState, at = now) =>
  Object.fromEntries(deviceSignals(state, at).map((draft) => [draft.scfControlId, draft.outcome]));

const versionOf = (state: DeviceState) => deviceSignals(state, now)[0]?.sourceVersion;

describe("the device adapter's rule links (9.6)", () => {
  test("each check kind reaches its SCF controls", () => {
    expect(DEVICE_CONTROLS).toEqual({
      disk_encryption: ["CRY-07.1", "MDM-04"],
      screen_lock: ["CFG-04.3"],
      firewall: ["END-07"],
      antivirus: ["END-04"],
      os_up_to_date: ["VPM-08"],
      password_policy: ["IAC-15"],
    });

    expect(deviceAdapter.links).toEqual({
      by: "rule",
      controls: ["CRY-07.1", "MDM-04", "CFG-04.3", "IAC-15", "END-07", "END-04", "VPM-08"],
    });
  });

  test("a device event changes the fleet source of every check kind", () => {
    for (const type of ["device.checked", "device.removed", "device.stale"] as const) {
      expect(deviceAdapter.sourcesOf(event(type))).toEqual(DEVICE_CHECK_KINDS);
    }
  });

  test("a person who leaves takes their devices out of every fleet source", () => {
    expect(deviceAdapter.sourcesOf(event("person.updated"))).toEqual(DEVICE_CHECK_KINDS);
  });

  test("its events, task rule events and clock event are in the catalog", () => {
    const types = [
      ...deviceAdapter.events,
      ...(deviceAdapter.tasks ?? []).flatMap((rule) => rule.events),
      ...(deviceAdapter.clock ?? []).map((column) => column.event),
    ];

    for (const type of types) expect(EVENT_TYPES).toContain(type);
  });

  test("the clock reads last_check_in_at plus 7 days as device.stale", () => {
    expect(deviceAdapter.clock).toEqual([
      { table: "device", column: "last_check_in_at", event: "device.stale", offsetsDays: [7] },
    ]);
  });
});

describe("the fleet signal (9.6)", () => {
  test("passes when every active device of an active person passed within 7 days", () => {
    const drafts = deviceSignals(
      {
        kind: "disk_encryption",
        devices: [device("dev_b", { lastCheckInAt: hours(-30) }), device("dev_a")],
      },
      now,
    );

    expect(drafts.map((draft) => [draft.scfControlId, draft.outcome])).toEqual([
      ["CRY-07.1", "pass"],
      ["MDM-04", "pass"],
    ]);

    expect(drafts[0]?.proof).toEqual({
      summary: "2 devices pass the disk encryption check.",
      details: {
        kind: "disk_encryption",
        devices: 2,
        deviceIds: ["dev_a", "dev_b"],
        newestCheckInAt: hours(-1).toISOString(),
      },
      validUntil: null,
    });
  });

  test("a device that fails disk encryption fails CRY-07.1, medium with no fix-by", () => {
    const [draft] = deviceSignals(
      { kind: "disk_encryption", devices: [device("dev_a"), device("dev_b", { status: "fail" })] },
      now,
    );

    expect(draft).toMatchObject({
      scfControlId: "CRY-07.1",
      outcome: "fail",
      severity: "medium",
      fixBy: null,
      proof: null,
    });
  });

  test("a device whose read was unknown, or that never reported, fails the fleet", () => {
    expect(
      outcomes({ kind: "firewall", devices: [device("dev_a", { status: "unknown" })] }),
    ).toEqual({ "END-07": "fail" });

    expect(
      outcomes({
        kind: "firewall",
        devices: [device("dev_a", { status: null, lastCheckInAt: null })],
      }),
    ).toEqual({ "END-07": "fail" });
  });

  test("a device with no check-in for 7 days fails, though its last check passed", () => {
    const state: DeviceState = {
      kind: "screen_lock",
      devices: [device("dev_a", { lastCheckInAt: addDays(now, -7) })],
    };

    expect(outcomes(state)).toEqual({ "CFG-04.3": "fail" });
    expect(outcomes(state, addDays(now, -1))).toEqual({ "CFG-04.3": "pass" });
  });

  test("leaving and left people, and checks a platform has no rule for, are out of scope", () => {
    expect(
      outcomes({
        kind: "password_policy",
        devices: [
          device("dev_a", { personStatus: "leaving", status: "fail" }),
          device("dev_b", { personStatus: "left", status: "fail" }),
          device("dev_c", { expected: false, status: null }),
          device("dev_d"),
        ],
      }),
    ).toEqual({ "IAC-15": "pass" });
  });

  test("with no device in scope the signal is void", () => {
    expect(outcomes({ kind: "antivirus", devices: [] })).toEqual({ "END-04": "void" });
    expect(
      outcomes({ kind: "os_up_to_date", devices: [device("dev_a", { personStatus: "left" })] }),
    ).toEqual({ "VPM-08": "void" });
  });

  test("a new check-in keeps the proof's version; a change of fleet makes a new one", () => {
    const one = versionOf({
      kind: "antivirus",
      devices: [device("dev_a", { lastCheckInAt: hours(-3) })],
    });

    expect(versionOf({ kind: "antivirus", devices: [device("dev_a")] })).toBe(one);
    expect(versionOf({ kind: "antivirus", devices: [device("dev_a"), device("dev_b")] })).not.toBe(
      one,
    );
  });
});

const facts = (change: {
  device?: Partial<DeviceTaskFacts["device"]>;
  person?: Partial<DeviceTaskFacts["person"]>;
  openSince?: DeviceTaskFacts["openSince"];
}): DeviceTaskFacts => ({
  device: {
    id: "dev_1",
    name: "Work MacBook",
    removed: false,
    enrolledAt: addDays(now, -30),
    lastCheckInAt: hours(-1),
    checks: { disk_encryption: "pass", screen_lock: "pass", os_up_to_date: "pass" },
    ...change.device,
  },
  person: {
    id: "per_1",
    name: "Pat Person",
    status: "active",
    leftAt: null,
    userId: "user_pat",
    managerUserId: "user_manager",
    ...change.person,
  },
  openSince: change.openSince ?? {},
  workspaceOwnerUserId: "user_owner",
});

/** A device enrolled at `enrolledAt` that has not checked in since. */
const neverCheckedIn = (enrolledAt: Date) =>
  facts({ device: { enrolledAt, lastCheckInAt: null, checks: {} } });

const ensured = (ops: readonly DeviceTaskOp[]) =>
  ops.flatMap((op) => (op.op === "ensure" ? [op.task] : []));

describe("the Device check rule (8.4.1)", () => {
  test("a device that fails disk encryption opens one task for its person", () => {
    const ops = planDeviceChecks(
      facts({ device: { checks: { disk_encryption: "fail", screen_lock: "pass" } } }),
      now,
    );

    expect(ensured(ops)).toEqual([
      {
        rule: "device_check",
        subjectRef: "device:dev_1:disk_encryption",
        title: "Turn on disk encryption on Work MacBook",
        closesWhen: "Closes when the device checks in and passes this check.",
        assigneeUserId: "user_pat",
        dueAt: addDays(now, 14),
        priority: "normal",
        links: { personId: "per_1" },
      },
    ]);

    // Every other kind, and the stale task, close.
    expect(ops.filter((op) => op.op === "close")).toHaveLength(DEVICE_CHECK_KINDS.length);
  });

  test("the Fail signal rule opens no task for device signals", () => {
    expect(FAIL_SIGNAL_EXCLUDED).toContain("device");
    expect(
      planFailSignal({
        sourceKind: "device",
        sourceId: "disk_encryption",
        sourceTitle: "disk encryption",
        sourceOwnerUserId: null,
        workspaceOwnerUserId: "user_owner",
        signals: [{ outcome: "fail", severity: "medium", fixBy: null, control: null }],
      }),
    ).toEqual([]);
  });

  test("a person without a member account gets their manager", () => {
    const [task] = ensured(
      planDeviceChecks(
        facts({ device: { checks: { firewall: "fail" } }, person: { userId: null } }),
        now,
      ),
    );

    expect(task?.assigneeUserId).toBe("user_manager");
  });

  test("a later check-in keeps the due date of the open task", () => {
    const ref = deviceCheckRef("dev_1", "disk_encryption");

    const [task] = ensured(
      planDeviceChecks(
        facts({
          device: { checks: { disk_encryption: "fail" } },
          openSince: { [ref]: addDays(now, -3) },
        }),
        now,
      ),
    );

    expect(task?.dueAt).toEqual(addDays(now, 11));
  });

  test("a passing check-in, a removal or the person leaving closes it", () => {
    const ref = deviceCheckRef("dev_1", "disk_encryption");

    const closes = (ops: readonly DeviceTaskOp[]) =>
      ops.some((op) => op.op === "close" && op.subjectRef === ref);

    expect(closes(planDeviceChecks(facts({}), now))).toBe(true);
    expect(
      closes(
        planDeviceChecks(
          facts({ device: { removed: true, checks: { disk_encryption: "fail" } } }),
          now,
        ),
      ),
    ).toBe(true);
    expect(
      closes(
        planDeviceChecks(
          facts({ device: { checks: { disk_encryption: "fail" } }, person: { status: "left" } }),
          now,
        ),
      ),
    ).toBe(true);
  });

  test("a device stale for 7 days opens one check-in task; a check-in closes it", () => {
    const stale = facts({ device: { lastCheckInAt: addDays(now, -7) } });

    expect(ensured(planDeviceChecks(stale, now))).toEqual([
      expect.objectContaining({
        rule: "device_check",
        subjectRef: "device:dev_1:check_in",
        title: "Get Work MacBook checking in again",
        assigneeUserId: "user_pat",
        dueAt: addDays(now, 14),
      }),
    ]);

    expect(ensured(planDeviceChecks(stale, addDays(now, -1)))).toEqual([]);
    expect(ensured(planDeviceChecks(facts({}), now))).toEqual([]);
  });

  test("a result the API could not verify, or the agent did not report, opens a task too", () => {
    const ops = planDeviceChecks(
      facts({ device: { checks: { disk_encryption: "unknown", firewall: "pass" } } }),
      now,
    );

    expect(ensured(ops)).toEqual([
      expect.objectContaining({
        subjectRef: "device:dev_1:disk_encryption",
        title: "Check disk encryption on Work MacBook",
        assigneeUserId: "user_pat",
      }),
    ]);
  });

  test("a device that never checked in opens a check-in task 7 days after its enrolment", () => {
    expect(ensured(planDeviceChecks(neverCheckedIn(addDays(now, -6)), now))).toEqual([]);
    expect(ensured(planDeviceChecks(neverCheckedIn(addDays(now, -7)), now))).toEqual([
      expect.objectContaining({
        subjectRef: "device:dev_1:check_in",
        title: "Get Work MacBook checking in",
      }),
    ]);
  });

  test("every device that fails the fleet signal has a Device check task (9.6)", () => {
    const statuses = ["pass", "fail", "unknown", null] as const;
    const seen = [hours(-1), addDays(now, -8), null] as const;

    for (const kind of DEVICE_CHECK_KINDS) {
      for (const status of statuses) {
        for (const lastCheckInAt of seen) {
          // A check-in stores every kind the device's platform expects, so a device that checked
          // in has a result for each; one with no result never checked in.
          if (status === null && lastCheckInAt !== null) continue;

          const failing = deviceSignals(
            { kind, devices: [device("dev_1", { status, lastCheckInAt })] },
            now,
          ).every((draft) => draft.outcome === "fail");

          // The clock reaches a device that never checked in 7 days after its enrolment, which
          // is when its task opens.
          const tasks = ensured(
            planDeviceChecks(
              facts({
                device: {
                  enrolledAt: addDays(now, -7),
                  lastCheckInAt,
                  checks: status === null ? {} : { [kind]: status },
                },
              }),
              now,
            ),
          );

          expect({ kind, status, lastCheckInAt, opens: tasks.length > 0 }).toEqual({
            kind,
            status,
            lastCheckInAt,
            opens: failing,
          });
        }
      }
    }
  });
});

describe("the Device return rule (8.4.1)", () => {
  test("a person leaving opens Collect or wipe for their manager, due on the leaving date", () => {
    const leftAt = addDays(now, 10);

    expect(planDeviceReturn(facts({ person: { status: "leaving", leftAt } }))).toEqual([
      {
        op: "ensure",
        task: {
          rule: "device_return",
          subjectRef: deviceReturnRef("dev_1"),
          title: "Collect or wipe Work MacBook",
          closesWhen: "Closes when the device is removed.",
          assigneeUserId: "user_manager",
          dueAt: leftAt,
          priority: "normal",
          links: { personId: "per_1" },
        },
      },
    ]);
  });

  test("with no manager it goes to the workspace owner", () => {
    const [op] = planDeviceReturn(facts({ person: { status: "left", managerUserId: null } }));

    expect(op?.op === "ensure" ? op.task.assigneeUserId : null).toBe("user_owner");
  });

  test("device.removed closes it; an active person has none", () => {
    expect(
      planDeviceReturn(facts({ device: { removed: true }, person: { status: "left" } })),
    ).toEqual([{ op: "close", rule: "device_return", subjectRef: "device_return:dev_1" }]);

    expect(planDeviceReturn(facts({}))).toEqual([
      { op: "close", rule: "device_return", subjectRef: "device_return:dev_1" },
    ]);
  });

  test("each rule has its own subject ref prefix", () => {
    expect(DEVICE_TASK_RULES.device_check.prefix).toBe("device");
    expect(DEVICE_TASK_RULES.device_return.prefix).toBe("device_return");
    expect(deviceCheckRef("dev_1", "firewall").startsWith("device:")).toBe(true);
    expect(deviceReturnRef("dev_1").startsWith("device_return:")).toBe(true);
  });
});
