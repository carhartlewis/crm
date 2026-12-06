import { describe, expect, test } from "bun:test";
import { addDays } from "./state.ts";
import {
  type FailSignalFacts,
  planAcceptanceExpiry,
  planEvidenceDue,
  planFailSignal,
  planOwnerChange,
  planPersonChecks,
  planPolicyReview,
  planVendorReview,
  priorityOf,
  TASK_RULES,
  type TaskOp,
  WORKFORCE_KINDS,
  planSigninLost,
  SIGNIN_LOST_DAYS,
  signinLostRef,
  applyItemOps,
  assignItems,
  isTaskKindRef,
  kindTaskFigures,
  reassignItems,
  taskKindByRef,
  taskKindOf,
  taskKindRef,
  topPriority,
  wordsBasisOf,
} from "./tasks.ts";

const now = new Date("2026-12-03T12:00:00.000Z");
const days = (count: number) => addDays(now, count);

const ensured = (ops: readonly TaskOp[]) =>
  ops.flatMap((op) => (op.op === "ensure" ? [op.task] : []));

const close = (subjectRef: string): Extract<TaskOp, { op: "close" }> => ({
  op: "close",
  rule: "fail_signal",
  subjectRef,
});

const closed = (ops: readonly TaskOp[]) =>
  ops.flatMap((op) => (op.op === "close" ? [op.subjectRef] : []));

describe("task rules", () => {
  test("every rule that opens tasks has its own subject_ref prefix", () => {
    const prefixes = Object.values(TASK_RULES).flatMap((rule) =>
      rule.prefix ? [rule.prefix] : [],
    );

    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  test("priority comes from severity", () => {
    expect(priorityOf("critical")).toBe("urgent");
    expect(priorityOf("high")).toBe("high");
    expect(priorityOf("medium")).toBe("normal");
    expect(priorityOf("low")).toBe("low");
    expect(priorityOf(null)).toBe("low");
  });
});

const control = (id: string, weight: number, ownerUserId: string | null, inScope = true) => ({
  id,
  weight,
  ownerUserId,
  inScope,
});

const failFacts = (overrides: Partial<FailSignalFacts>): FailSignalFacts => ({
  sourceKind: "vendor",
  sourceId: "vnd_1",
  sourceTitle: "Acme Cloud",
  sourceOwnerUserId: "usr_vendor",
  workspaceOwnerUserId: "usr_owner",
  signals: [],
  ...overrides,
});

describe("fail signal", () => {
  test("one task per source for the owner of its heaviest in-scope control", () => {
    const ops = planFailSignal(
      failFacts({
        signals: [
          {
            outcome: "fail",
            severity: "medium",
            fixBy: null,
            control: control("ctl_a", 7, "usr_a"),
          },
          {
            outcome: "fail",
            severity: "high",
            fixBy: days(30),
            control: control("ctl_b", 9, "usr_b"),
          },
          {
            outcome: "fail",
            severity: "medium",
            fixBy: days(5),
            control: control("ctl_c", 10, "usr_c", false),
          },
        ],
      }),
    );

    expect(ensured(ops)).toEqual([
      {
        rule: "fail_signal",
        subjectRef: "signal:vendor:vnd_1",
        title: "Fix Acme Cloud",
        closesWhen: expect.any(String),
        assigneeUserId: "usr_b",
        dueAt: days(5),
        priority: "high",
        links: { controlId: "ctl_b" },
      },
    ]);
  });

  test("falls back to the source owner, then the workspace owner", () => {
    const signal = { outcome: "fail" as const, severity: "medium" as const, fixBy: null };

    expect(
      ensured(
        planFailSignal(failFacts({ signals: [{ ...signal, control: control("ctl_a", 9, null) }] })),
      )[0]?.assigneeUserId,
    ).toBe("usr_vendor");
    expect(
      ensured(
        planFailSignal(
          failFacts({ sourceOwnerUserId: null, signals: [{ ...signal, control: null }] }),
        ),
      )[0]?.assigneeUserId,
    ).toBe("usr_owner");
  });

  test("pass, accepted, void and low signals close it", () => {
    const ops = planFailSignal(
      failFacts({
        signals: [
          { outcome: "pass", severity: null, fixBy: null, control: null },
          { outcome: "accepted", severity: "critical", fixBy: days(-1), control: null },
          { outcome: "fail", severity: "low", fixBy: null, control: null },
        ],
      }),
    );

    expect(ops).toEqual([{ op: "close", rule: "fail_signal", subjectRef: "signal:vendor:vnd_1" }]);
  });

  test("no Fail signal task for workforce, device or vendor requirement signals", () => {
    const signals = [
      { outcome: "fail" as const, severity: "critical" as const, fixBy: null, control: null },
    ];

    for (const sourceKind of ["workforce", "device", "vendor_requirement"]) {
      expect(planFailSignal(failFacts({ sourceKind, signals }))).toEqual([]);
    }
  });
});

describe("evidence due", () => {
  const evidence = {
    id: "evd_1",
    name: "Access reviews",
    applicable: true,
    paused: false,
    status: "due_soon" as const,
    validUntil: days(10),
    ownerUserId: null,
  };

  test("evidence.due opens a task for the evidence owner, else its first control's owner", () => {
    const [task] = ensured(
      planEvidenceDue({
        trigger: "due",
        evidence,
        firstControl: { id: "ctl_1", ownerUserId: "usr_ctl" },
      }),
    );

    expect(task).toMatchObject({
      subjectRef: "evidence:evd_1",
      assigneeUserId: "usr_ctl",
      dueAt: days(10),
      links: { evidenceId: "evd_1", controlId: "ctl_1" },
    });
  });

  test("a proof that makes the item current closes it; one that does not changes nothing", () => {
    expect(
      closed(
        planEvidenceDue({
          trigger: "proof",
          evidence: { ...evidence, status: "current" },
          firstControl: null,
        }),
      ),
    ).toEqual(["evidence:evd_1"]);
    expect(planEvidenceDue({ trigger: "proof", evidence, firstControl: null })).toEqual([]);
  });

  test("a paused or not-applicable item gets no task", () => {
    for (const item of [
      { ...evidence, paused: true },
      { ...evidence, applicable: false },
    ]) {
      expect(
        ensured(planEvidenceDue({ trigger: "due", evidence: item, firstControl: null })),
      ).toEqual([]);
    }
  });
});

describe("acceptance expiry and owner change", () => {
  const risk = { id: "rsk_1", title: "Legacy VPN", ownerUserId: "usr_risk", open: true };

  test("risk_acceptance.expiring opens a task for the risk owner, due at the expiry", () => {
    const [task] = ensured(
      planAcceptanceExpiry({
        trigger: "expiring",
        risk,
        expiresAt: days(14),
        workspaceOwnerUserId: "usr_owner",
      }),
    );

    expect(task).toMatchObject({
      subjectRef: "risk_acceptance:rsk_1",
      assigneeUserId: "usr_risk",
      dueAt: days(14),
    });
  });

  test("a new acceptance or a close ends it", () => {
    for (const trigger of ["accepted", "closed"] as const) {
      expect(
        closed(
          planAcceptanceExpiry({ trigger, risk, expiresAt: null, workspaceOwnerUserId: null }),
        ),
      ).toEqual(["risk_acceptance:rsk_1"]);
    }
  });

  test("an owner change moves the control's open hub tasks", () => {
    expect(planOwnerChange("ctl_1", "usr_new")).toEqual([
      { op: "reassign", controlId: "ctl_1", assigneeUserId: "usr_new" },
    ]);
  });
});

describe("person check (workforce adapter)", () => {
  const person = {
    id: "psn_1",
    name: "Ada Lovelace",
    status: "active" as const,
    leftAt: null,
    startedAt: days(-5),
    createdAt: days(-6),
    managerUserId: "usr_manager",
  };

  test("one task per missing kind, for the manager, due 30 days after the start", () => {
    const ops = planPersonChecks(
      {
        person,
        checks: [
          { kind: "background_check", status: "passed", validUntil: null },
          { kind: "security_awareness", status: "passed", validUntil: days(-1) },
        ],
        workspaceOwnerUserId: "usr_owner",
      },
      now,
    );

    expect(ops).toHaveLength(WORKFORCE_KINDS.length);
    expect(ensured(ops).map((task) => task.subjectRef)).toEqual([
      "person_check:psn_1:policy_acknowledgement",
      "person_check:psn_1:security_awareness",
    ]);
    expect(ensured(ops)[0]).toMatchObject({
      assigneeUserId: "usr_manager",
      dueAt: days(25),
      links: { personId: "psn_1" },
    });
    expect(closed(ops)).toEqual([
      "person_check:psn_1:background_check",
      "person_check:psn_1:departure",
    ]);
  });

  test("leaving the scope closes the others and opens the departure check", () => {
    const ops = planPersonChecks(
      {
        person: { ...person, status: "left", leftAt: days(-2), managerUserId: null },
        checks: [],
        workspaceOwnerUserId: "usr_owner",
      },
      now,
    );

    expect(ensured(ops).map((task) => [task.subjectRef, task.assigneeUserId, task.dueAt])).toEqual([
      ["person_check:psn_1:departure", "usr_owner", days(28)],
    ]);
  });

  test("Mark as left (status leaving) closes the others and opens the departure check", () => {
    const ops = planPersonChecks(
      {
        person: { ...person, status: "leaving", leftAt: now, managerUserId: "usr_manager" },
        checks: [],
        workspaceOwnerUserId: "usr_owner",
      },
      now,
    );

    expect(ensured(ops).map((task) => [task.subjectRef, task.assigneeUserId, task.dueAt])).toEqual([
      ["person_check:psn_1:departure", "usr_manager", days(30)],
    ]);
  });

  test("a recorded check closes its task, so running twice gives the same operations", () => {
    const facts = {
      person,
      checks: WORKFORCE_KINDS.map((kind) => ({
        kind,
        status: "passed" as const,
        validUntil: null,
      })),
      workspaceOwnerUserId: null,
    };

    expect(ensured(planPersonChecks(facts, now))).toEqual([]);
    expect(planPersonChecks(facts, now)).toEqual(planPersonChecks(facts, now));
  });
});

describe("policy review and vendor review", () => {
  const policy = {
    id: "pol_1",
    name: "Access Control Policy",
    status: "published" as const,
    ownerUserId: "usr_policy",
    nextReviewAt: days(10),
  };

  test("policy.review_due opens a review for the owner", () => {
    const [task] = ensured(
      planPolicyReview({ trigger: "review_due", policy, workspaceOwnerUserId: null }, now),
    );

    expect(task).toMatchObject({
      subjectRef: "policy_review:pol_1",
      assigneeUserId: "usr_policy",
      dueAt: days(10),
    });
  });

  test("a publish with a new review date closes it; one still due leaves it open", () => {
    expect(
      closed(
        planPolicyReview(
          {
            trigger: "published",
            policy: { ...policy, nextReviewAt: days(365) },
            workspaceOwnerUserId: null,
          },
          now,
        ),
      ),
    ).toEqual(["policy_review:pol_1"]);
    expect(
      planPolicyReview({ trigger: "published", policy, workspaceOwnerUserId: null }, now),
    ).toEqual([]);
  });

  test("an unpublished policy closes its review, even one still due", () => {
    expect(
      closed(
        planPolicyReview(
          {
            trigger: "unpublished",
            policy: { ...policy, status: "draft" },
            workspaceOwnerUserId: null,
          },
          now,
        ),
      ),
    ).toEqual(["policy_review:pol_1"]);
  });

  const vendor = {
    id: "vnd_1",
    name: "Acme Cloud",
    status: "active" as const,
    ownerUserId: "usr_vendor",
    reviewDueAt: days(-1),
  };

  test("vendor.review_due opens a review; a new review date or archiving closes it", () => {
    expect(
      ensured(
        planVendorReview({ trigger: "review_due", vendor, workspaceOwnerUserId: null }, now),
      )[0],
    ).toMatchObject({ subjectRef: "vendor_report:vnd_1", assigneeUserId: "usr_vendor" });
    expect(
      closed(
        planVendorReview(
          {
            trigger: "updated",
            vendor: { ...vendor, reviewDueAt: days(365) },
            workspaceOwnerUserId: null,
          },
          now,
        ),
      ),
    ).toEqual(["vendor_report:vnd_1"]);
    expect(
      closed(
        planVendorReview(
          {
            trigger: "archived",
            vendor: { ...vendor, status: "archived" },
            workspaceOwnerUserId: null,
          },
          now,
        ),
      ),
    ).toEqual(["vendor_report:vnd_1"]);
  });
});

describe("planSigninLost (ADR 0058)", () => {
  const lostAt = new Date("2026-12-04T09:00:00Z");

  test("a sign-in that needs a sign-in opens one task for its owner", () => {
    expect(
      planSigninLost({
        signinId: "bsn_1",
        signin: { label: "Google Admin", status: "needs_login", ownerUserId: "u1", lostAt },
        workspaceOwnerUserId: "owner",
      }),
    ).toEqual([
      {
        op: "ensure",
        task: {
          rule: "signin_lost",
          subjectRef: signinLostRef("bsn_1"),
          title: "Sign in to Google Admin again",
          closesWhen:
            "Closes when someone signs in again in Comp AI's browser, or the sign-in is removed.",
          assigneeUserId: "u1",
          dueAt: addDays(lostAt, SIGNIN_LOST_DAYS),
          priority: "high",
          links: {},
        },
      },
    ]);
  });

  test("without an owner the workspace owner gets it", () => {
    const [op] = planSigninLost({
      signinId: "bsn_1",
      signin: { label: "Okta", status: "needs_login", ownerUserId: null, lostAt },
      workspaceOwnerUserId: "owner",
    });

    expect(op?.op === "ensure" ? op.task.assigneeUserId : null).toBe("owner");
  });

  test("a saved again, paused or removed sign-in closes it", () => {
    const closing: readonly TaskOp[] = [
      { op: "close", rule: "signin_lost", subjectRef: "browser_signin:bsn_1" },
    ];

    for (const status of ["active", "paused"] as const)
      expect(
        planSigninLost({
          signinId: "bsn_1",
          signin: { label: "Okta", status, ownerUserId: "u1", lostAt },
          workspaceOwnerUserId: null,
        }),
      ).toEqual(closing);

    expect(planSigninLost({ signinId: "bsn_1", signin: null, workspaceOwnerUserId: null })).toEqual(
      closing,
    );
  });
});

describe("task kinds", () => {
  test("a failing policy's item is Publish and approve policies", () => {
    const kind = taskKindOf("signal:policy:pol_1");

    expect(kind?.title).toBe("Publish and approve policies");
    expect(kind?.key).toBe("fail_signal:policy");
    expect(taskKindOf("signal:policy:pol_2")?.key).toBe(kind?.key ?? "");
  });

  test("failing sources go by kind, person checks by check kind", () => {
    expect(taskKindOf("signal:vendor:vnd_1")?.key).toBe("fail_signal:vendor");
    expect(taskKindOf("signal:something_new:x")?.title).toBe("Fix failing checks");
    expect(taskKindOf("person_check:per_1:background_check")?.key).toBe(
      "person_check:background_check",
    );
    expect(taskKindOf("person_check:per_2:departure")?.title).toBe("Finish departures");
    expect(taskKindOf("person_check:per_2:device")).toBeNull();
  });

  test("every rule that opens tasks has a kind, and no two rules share one", () => {
    const keys = Object.values(TASK_RULES).flatMap((rule) => {
      if (!rule.prefix) return [];

      const sample =
        rule.id === "fail_signal"
          ? `${rule.prefix}:policy:x`
          : rule.id === "person_check"
            ? `${rule.prefix}:x:${WORKFORCE_KINDS[0]}`
            : `${rule.prefix}:x`;

      const kind = taskKindOf(sample);

      expect(kind).not.toBeNull();

      return kind ? [kind.key] : [];
    });

    expect(new Set(keys).size).toBe(keys.length);
  });

  test("a kind's ref leads back to its kind", () => {
    for (const item of [
      "signal:policy:pol_1",
      "person_check:per_1:security_awareness",
      "evidence:evi_1",
      "device:dev_1:disk_encryption",
      "device_return:dev_1",
    ]) {
      const kind = taskKindOf(item);
      const ref = taskKindRef(kind?.key ?? "");

      expect(isTaskKindRef(ref)).toBe(true);
      expect(taskKindByRef(ref)).toEqual(kind);
      expect(taskKindOf(ref)).toBeNull();
    }

    expect(taskKindByRef("kind:nothing")).toBeNull();
    expect(taskKindByRef("evidence:evi_1")).toBeNull();
    expect(taskKindOf(null)).toBeNull();
    expect(taskKindOf("unknown:1")).toBeNull();
  });

  test("a kind task takes the most urgent priority of its items", () => {
    expect(topPriority(["low", "high", "normal"])).toBe("high");
    expect(topPriority([])).toBe("low");
  });
});

const ensure = (
  subjectRef: string,
  overrides: Partial<Extract<TaskOp, { op: "ensure" }>["task"]> = {},
): Extract<TaskOp, { op: "ensure" }> => ({
  op: "ensure",
  task: {
    rule: "fail_signal",
    subjectRef,
    title: `Fix ${subjectRef}`,
    closesWhen: "Closes when it passes.",
    assigneeUserId: "usr_rule",
    dueAt: null,
    priority: "normal",
    links: {},
    ...overrides,
  },
});

describe("task items", () => {
  test("items open, update in place and close, and the task follows them", () => {
    const first = applyItemOps(
      [],
      [
        ensure("signal:policy:a", { dueAt: days(9) }),
        ensure("signal:policy:b", { dueAt: days(3), priority: "high" }),
      ],
      now,
    );

    expect(first).toMatchObject({ opened: 2, closed: 0, changed: true });
    expect(first.items.map((item) => item.ref)).toEqual(["signal:policy:b", "signal:policy:a"]);
    expect(kindTaskFigures(first.items)).toEqual({
      priority: "high",
      dueAt: days(3).toISOString(),
      assigneeUserId: "usr_rule",
    });

    // A member's assignee stays; a new title is not a change of records.
    const chosen = assignItems(first.items, "usr_member");

    const later = applyItemOps(
      chosen,
      [ensure("signal:policy:a", { title: "Publish A" })],
      days(1),
    );

    expect(later.changed).toBe(false);
    expect(later.items.find((item) => item.ref === "signal:policy:a")).toMatchObject({
      title: "Publish A",
      assignee_user_id: "usr_member",
      opened_at: now.toISOString(),
    });

    const done = applyItemOps(
      later.items,
      [close("signal:policy:a"), close("signal:policy:b")],
      now,
    );

    expect(done).toMatchObject({ items: [], closed: 2, changed: true });
  });

  test("an item that moves to another control goes to that control's owner", () => {
    const { items } = applyItemOps(
      [],
      [ensure("signal:vendor:v", { links: { controlId: "ctl_1" } })],
      now,
    );

    const mine = assignItems(items, "usr_member");

    const moved = applyItemOps(
      mine,
      [ensure("signal:vendor:v", { assigneeUserId: "usr_owner2", links: { controlId: "ctl_2" } })],
      now,
    );

    expect(moved.items[0]).toMatchObject({ control_id: "ctl_2", assignee_user_id: "usr_owner2" });
    expect(reassignItems(moved.items, "ctl_2", "usr_new")?.[0]?.assignee_user_id).toBe("usr_new");
    expect(reassignItems(moved.items, "ctl_9", "usr_new")).toBeNull();
  });

  test("the words basis changes with the records, not their order", () => {
    const { items } = applyItemOps([], [ensure("evidence:a"), ensure("evidence:b")], now);

    expect(wordsBasisOf(items)).toBe(wordsBasisOf(items.toReversed()));
    expect(wordsBasisOf(items)).not.toBe(wordsBasisOf(items.slice(1)));
  });
});
