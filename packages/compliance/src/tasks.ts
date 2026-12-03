import type {
  EvidenceStatus,
  PersonCheckKind,
  PersonCheckStatus,
  PersonStatus,
  PolicyStatus,
  Severity,
  SignalOutcome,
  SourceKind,
  TaskPriority,
  VendorStatus,
} from "@comp/core/compliance";
import type { EventType } from "@comp/core/events";
import { addDays, isCountingCheck } from "./state.ts";

/**
 * Hub task rules (spec 8.4.1) as a pure planner. The `tasks` listener reads the current rows a
 * rule needs, calls its `plan…` function and hands the operations to `TaskWriter`, which upserts
 * on `(workspace_id, producer, subject_ref)`. Every rule has its own `subject_ref` prefix, so two
 * rules never share a task, and a rule and subject never get two.
 */

export type TaskRuleId =
  | "fail_signal"
  | "evidence_due"
  | "acceptance_expiry"
  | "owner_change"
  | "person_check"
  | "policy_review"
  | "vendor_review";

export interface TaskRuleInfo {
  readonly id: TaskRuleId;
  /** The `subject_ref` prefix; null for a rule that moves tasks and opens none. */
  readonly prefix: string | null;
  /** The events that open, close or move its tasks. */
  readonly events: readonly EventType[];
  /** `tasks` for a core rule, else the source kind of the adapter that holds it. */
  readonly owner: "tasks" | SourceKind;
}

export const TASK_RULES = {
  fail_signal: {
    id: "fail_signal",
    prefix: "signal",
    events: ["control_signal.changed"],
    owner: "tasks",
  },
  evidence_due: {
    id: "evidence_due",
    prefix: "evidence",
    events: ["evidence.due", "evidence_proof.added"],
    owner: "tasks",
  },
  acceptance_expiry: {
    id: "acceptance_expiry",
    prefix: "risk_acceptance",
    events: ["risk_acceptance.expiring", "risk.accepted", "risk.closed"],
    owner: "tasks",
  },
  owner_change: { id: "owner_change", prefix: null, events: ["control.updated"], owner: "tasks" },
  person_check: {
    id: "person_check",
    prefix: "person_check",
    events: ["person.added", "person.updated", "person_check.decided", "person_check.expired"],
    owner: "workforce",
  },
  policy_review: {
    id: "policy_review",
    prefix: "policy_review",
    events: ["policy.review_due", "policy.published", "policy.archived"],
    owner: "policy",
  },
  vendor_review: {
    id: "vendor_review",
    prefix: "vendor_report",
    events: ["vendor.review_due", "vendor.updated", "vendor.archived"],
    owner: "vendor",
  },
} as const satisfies Readonly<Record<TaskRuleId, TaskRuleInfo>>;

/** The rules that live in the `tasks` listener itself. */
export const CORE_TASK_RULES: readonly TaskRuleInfo[] = Object.values(TASK_RULES).filter(
  (rule) => rule.owner === "tasks",
);

/** The events of the core rules. */
export const CORE_TASK_EVENTS: readonly EventType[] = [
  ...new Set(CORE_TASK_RULES.flatMap((rule) => rule.events)),
];

/** The record a task points at, besides its rule's subject. */
export interface TaskLinks {
  readonly controlId?: string;
  readonly evidenceId?: string;
  readonly riskId?: string;
  readonly personId?: string;
  readonly vendorId?: string;
  readonly policyId?: string;
}

export interface TaskDraft {
  readonly rule: TaskRuleId;
  readonly subjectRef: string;
  readonly title: string;
  /** Shown on the sheet. */
  readonly closesWhen: string;
  readonly assigneeUserId: string | null;
  readonly dueAt: Date | null;
  readonly priority: TaskPriority;
  readonly links: TaskLinks;
}

export type TaskOp =
  /** Opens the task, or updates the open one, for this rule and subject. */
  | { readonly op: "ensure"; readonly task: TaskDraft }
  /** Completes the open task for this rule and subject, if there is one. */
  | { readonly op: "close"; readonly rule: TaskRuleId; readonly subjectRef: string }
  /** Moves the open hub tasks of a control to a new assignee. */
  | { readonly op: "reassign"; readonly controlId: string; readonly assigneeUserId: string | null };

const close = (rule: TaskRuleId, subjectRef: string): TaskOp => ({ op: "close", rule, subjectRef });

/** Priority from severity: critical is urgent, high is high, medium is normal, others low. */
export function priorityOf(severity: Severity | null): TaskPriority {
  switch (severity) {
    case "critical":
      return "urgent";
    case "high":
      return "high";
    case "medium":
      return "normal";
    default:
      return "low";
  }
}

/** Days to fix a failing finding, from comp-neo's pentest `SLA_DAYS`; null: no fix-by date. */
export const SLA_DAYS: Readonly<Record<Severity, number | null>> = {
  critical: 7,
  high: 30,
  medium: 90,
  low: null,
  info: null,
};

const SEVERITY_ORDER: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

// ─── Fail signal ─────────────────────────────────────────────────────────────────────────────

/** Source kinds whose own rules open one task per person, device or requirement. */
export const FAIL_SIGNAL_EXCLUDED: readonly string[] = [
  "workforce",
  "device",
  "vendor_requirement",
];

export interface FailSignalFacts {
  readonly sourceKind: string;
  readonly sourceId: string;
  /** What a member reads, such as the vendor or policy name. */
  readonly sourceTitle: string;
  readonly sourceOwnerUserId: string | null;
  readonly workspaceOwnerUserId: string | null;
  /** Every signal of the source, with the workspace control of its SCF control, if any. */
  readonly signals: readonly {
    readonly outcome: SignalOutcome;
    readonly severity: Severity | null;
    readonly fixBy: Date | null;
    readonly control: {
      readonly id: string;
      readonly ownerUserId: string | null;
      readonly weight: number;
      readonly inScope: boolean;
    } | null;
  }[];
}

export const failSignalRef = (sourceKind: string, sourceId: string) =>
  `signal:${sourceKind}:${sourceId}`;

/**
 * One task per failing source with a critical, high or medium signal, for the owner of its
 * heaviest in-scope control, else the source's owner, else the workspace owner. It closes when no
 * such signal is left: every one is `pass`, `accepted` or `void`.
 */
export function planFailSignal(facts: FailSignalFacts): readonly TaskOp[] {
  if (FAIL_SIGNAL_EXCLUDED.includes(facts.sourceKind)) return [];

  const subjectRef = failSignalRef(facts.sourceKind, facts.sourceId);

  const failing = facts.signals.filter(
    (signal) =>
      signal.outcome === "fail" &&
      (signal.severity === "critical" ||
        signal.severity === "high" ||
        signal.severity === "medium"),
  );

  if (failing.length === 0) return [close("fail_signal", subjectRef)];

  const control = failing
    .flatMap((signal) => (signal.control?.inScope ? [signal.control] : []))
    .toSorted((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))[0];

  const severity =
    SEVERITY_ORDER.find((level) => failing.some((signal) => signal.severity === level)) ?? null;

  const dueAt = failing
    .flatMap((signal) => (signal.fixBy ? [signal.fixBy] : []))
    .reduce<Date | null>((min, date) => (min === null || date < min ? date : min), null);

  return [
    {
      op: "ensure",
      task: {
        rule: "fail_signal",
        subjectRef,
        title: `Fix ${facts.sourceTitle}`,
        closesWhen: "Closes when the check passes, or when its risk is accepted.",
        assigneeUserId:
          control?.ownerUserId ?? facts.sourceOwnerUserId ?? facts.workspaceOwnerUserId,
        dueAt,
        priority: priorityOf(severity),
        links: control ? { controlId: control.id } : {},
      },
    },
  ];
}

// ─── Evidence due ────────────────────────────────────────────────────────────────────────────

export interface EvidenceDueFacts {
  readonly trigger: "due" | "proof";
  readonly evidence: {
    readonly id: string;
    readonly name: string;
    readonly applicable: boolean;
    readonly paused: boolean;
    readonly status: EvidenceStatus;
    readonly validUntil: Date | null;
    readonly ownerUserId: string | null;
  };
  /** The item's first control, whose owner takes the task when the item has none. */
  readonly firstControl: { readonly id: string; readonly ownerUserId: string | null } | null;
}

export const evidenceDueRef = (evidenceId: string) => `evidence:${evidenceId}`;

/**
 * `evidence.due` opens a task for an applicable item that is not paused. A proof that makes the
 * item `current` closes it, as does the item becoming not applicable or paused.
 */
export function planEvidenceDue(facts: EvidenceDueFacts): readonly TaskOp[] {
  const { evidence } = facts;
  const subjectRef = evidenceDueRef(evidence.id);

  if (!evidence.applicable || evidence.paused || evidence.status === "current") {
    return [close("evidence_due", subjectRef)];
  }

  if (facts.trigger !== "due") return [];

  return [
    {
      op: "ensure",
      task: {
        rule: "evidence_due",
        subjectRef,
        title:
          evidence.status === "due_soon"
            ? `Renew the proof for ${evidence.name}`
            : `Add proof for ${evidence.name}`,
        closesWhen: "Closes when a new proof makes this evidence current.",
        assigneeUserId: evidence.ownerUserId ?? facts.firstControl?.ownerUserId ?? null,
        dueAt: evidence.validUntil,
        priority: evidence.status === "due_soon" ? "normal" : "high",
        links: facts.firstControl
          ? { evidenceId: evidence.id, controlId: facts.firstControl.id }
          : { evidenceId: evidence.id },
      },
    },
  ];
}

// ─── Acceptance expiry ───────────────────────────────────────────────────────────────────────

export interface AcceptanceExpiryFacts {
  readonly trigger: "expiring" | "accepted" | "closed";
  readonly risk: {
    readonly id: string;
    readonly title: string;
    readonly ownerUserId: string | null;
    readonly open: boolean;
  };
  /** The acceptance about to expire. */
  readonly expiresAt: Date | null;
  readonly workspaceOwnerUserId: string | null;
}

export const acceptanceExpiryRef = (riskId: string) => `risk_acceptance:${riskId}`;

/** `risk_acceptance.expiring` opens a task for the risk owner; a new acceptance or a close ends it. */
export function planAcceptanceExpiry(facts: AcceptanceExpiryFacts): readonly TaskOp[] {
  const subjectRef = acceptanceExpiryRef(facts.risk.id);

  if (facts.trigger !== "expiring" || !facts.risk.open) {
    return [close("acceptance_expiry", subjectRef)];
  }

  return [
    {
      op: "ensure",
      task: {
        rule: "acceptance_expiry",
        subjectRef,
        title: `Review the accepted risk ${facts.risk.title}`,
        closesWhen: "Closes when the risk is accepted again or closed.",
        assigneeUserId: facts.risk.ownerUserId ?? facts.workspaceOwnerUserId,
        dueAt: facts.expiresAt,
        priority: "high",
        links: { riskId: facts.risk.id },
      },
    },
  ];
}

// ─── Owner change ────────────────────────────────────────────────────────────────────────────

/** `control.updated { change: owner }` moves the control's open hub tasks to the new owner. */
export function planOwnerChange(controlId: string, ownerUserId: string | null): readonly TaskOp[] {
  return [{ op: "reassign", controlId, assigneeUserId: ownerUserId }];
}

// ─── Person check (workforce adapter) ────────────────────────────────────────────────────────

/** The check kinds of the workforce adapter; `device` checks belong to the device adapter. */
export const WORKFORCE_KINDS = [
  "background_check",
  "policy_acknowledgement",
  "security_awareness",
  "departure",
] as const satisfies readonly PersonCheckKind[];

export type WorkforceKind = (typeof WORKFORCE_KINDS)[number];

/** People who left this many days ago or less still need their departure check. */
export const DEPARTURE_SCOPE_DAYS = 90;

export interface PersonScope {
  readonly status: PersonStatus;
  readonly leftAt: Date | null;
}

/**
 * Whether a person needs a check of a kind (9.5): people who are joining or active, or for
 * `departure`, people who are leaving (Mark as left, 4.5) or left in the last 90 days.
 */
export function inCheckScope(person: PersonScope, kind: WorkforceKind, now: Date) {
  if (kind !== "departure") return person.status === "joining" || person.status === "active";

  if (person.status === "leaving") return true;

  return (
    person.status === "left" &&
    person.leftAt !== null &&
    person.leftAt > addDays(now, -DEPARTURE_SCOPE_DAYS)
  );
}

const CHECK_TITLES: Readonly<Record<WorkforceKind, (name: string) => string>> = {
  background_check: (name) => `Run a background check for ${name}`,
  policy_acknowledgement: (name) => `Have ${name} acknowledge the policies`,
  security_awareness: (name) => `Have ${name} complete security awareness training`,
  departure: (name) => `Finish the departure of ${name}`,
};

const CHECK_CLOSES: Readonly<Record<WorkforceKind, string>> = {
  background_check: "Closes when a background check is recorded.",
  policy_acknowledgement: "Closes when the policies are acknowledged.",
  security_awareness: "Closes when the training is recorded.",
  departure: "Closes when the departure is recorded.",
};

export interface PersonCheckFacts {
  readonly person: PersonScope & {
    readonly id: string;
    readonly name: string;
    readonly startedAt: Date | null;
    readonly createdAt: Date;
    /** The member account of the person's manager. */
    readonly managerUserId: string | null;
  };
  /** The person's checks of every kind. */
  readonly checks: readonly {
    readonly kind: PersonCheckKind;
    readonly status: PersonCheckStatus;
    readonly validUntil: Date | null;
  }[];
  readonly workspaceOwnerUserId: string | null;
}

export const personCheckRef = (personId: string, kind: WorkforceKind) =>
  `person_check:${personId}:${kind}`;

/**
 * One task per person and kind while the person is in scope without a counting check of that
 * kind (8.4.1), for their manager, else the workspace owner, due 30 days after the scope began:
 * the start date, or for a departure the leaving date. A counting check, or leaving the scope,
 * closes it.
 */
export function planPersonChecks(facts: PersonCheckFacts, now: Date): readonly TaskOp[] {
  const { person } = facts;

  return WORKFORCE_KINDS.map((kind): TaskOp => {
    const subjectRef = personCheckRef(person.id, kind);

    const counted = facts.checks.some(
      (check) => check.kind === kind && isCountingCheck(check, now),
    );

    if (counted || !inCheckScope(person, kind, now)) return close("person_check", subjectRef);

    const start = (kind === "departure" ? person.leftAt : person.startedAt) ?? person.createdAt;

    return {
      op: "ensure",
      task: {
        rule: "person_check",
        subjectRef,
        title: CHECK_TITLES[kind](person.name),
        closesWhen: CHECK_CLOSES[kind],
        assigneeUserId: person.managerUserId ?? facts.workspaceOwnerUserId,
        dueAt: addDays(start, 30),
        priority: "normal",
        links: { personId: person.id },
      },
    };
  });
}

// ─── Policy review (policy adapter) ──────────────────────────────────────────────────────────

/** The days before `next_review_at` at which a policy falls due. */
export const POLICY_REVIEW_NOTICE_DAYS = 14;

export interface PolicyReviewFacts {
  readonly trigger: "review_due" | "published" | "archived";
  readonly policy: {
    readonly id: string;
    readonly name: string;
    readonly status: PolicyStatus;
    readonly ownerUserId: string | null;
    readonly nextReviewAt: Date | null;
  };
  readonly workspaceOwnerUserId: string | null;
}

export const policyReviewRef = (policyId: string) => `policy_review:${policyId}`;

/** `policy.review_due` opens a review for the owner; a publish with a new review date closes it. */
export function planPolicyReview(facts: PolicyReviewFacts, now: Date): readonly TaskOp[] {
  const { policy } = facts;
  const subjectRef = policyReviewRef(policy.id);

  const due =
    policy.nextReviewAt !== null && addDays(policy.nextReviewAt, -POLICY_REVIEW_NOTICE_DAYS) <= now;

  if (policy.status === "archived" || !due) return [close("policy_review", subjectRef)];

  if (facts.trigger !== "review_due") return [];

  return [
    {
      op: "ensure",
      task: {
        rule: "policy_review",
        subjectRef,
        title: `Review ${policy.name}`,
        closesWhen: "Closes when the policy is published with a new review date.",
        assigneeUserId: policy.ownerUserId ?? facts.workspaceOwnerUserId,
        dueAt: policy.nextReviewAt,
        priority: "normal",
        links: { policyId: policy.id },
      },
    },
  ];
}

// ─── Vendor review (vendor adapter) ──────────────────────────────────────────────────────────

export interface VendorReviewFacts {
  readonly trigger: "review_due" | "updated" | "archived";
  readonly vendor: {
    readonly id: string;
    readonly name: string;
    readonly status: VendorStatus;
    readonly ownerUserId: string | null;
    readonly reviewDueAt: Date | null;
  };
  readonly workspaceOwnerUserId: string | null;
}

export const vendorReviewRef = (vendorId: string) => `vendor_report:${vendorId}`;

/**
 * `vendor.review_due` opens a review for the vendor owner. An update that moves the review date
 * past now, or archiving the vendor, closes it. Report expiry joins this rule with the vendor
 * report events (phase 2).
 */
export function planVendorReview(facts: VendorReviewFacts, now: Date): readonly TaskOp[] {
  const { vendor } = facts;
  const subjectRef = vendorReviewRef(vendor.id);
  const due = vendor.reviewDueAt !== null && vendor.reviewDueAt <= now;

  if (vendor.status === "archived" || !due) return [close("vendor_review", subjectRef)];

  if (facts.trigger !== "review_due") return [];

  return [
    {
      op: "ensure",
      task: {
        rule: "vendor_review",
        subjectRef,
        title: `Review ${vendor.name}`,
        closesWhen: "Closes when the vendor gets a new review date.",
        assigneeUserId: vendor.ownerUserId ?? facts.workspaceOwnerUserId,
        dueAt: vendor.reviewDueAt,
        priority: "normal",
        links: { vendorId: vendor.id },
      },
    },
  ];
}
