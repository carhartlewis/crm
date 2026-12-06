import type {
  ConnectionStatus,
  EvidenceStatus,
  LinkSourceKind,
  PersonCheckKind,
  PersonCheckStatus,
  PersonStatus,
  PolicyStatus,
  Severity,
  SignalOutcome,
  SourceKind,
  TaskPriority,
  VendorDocumentKind,
  VendorRequirementStatus,
  VendorStatus,
} from "@comp/core/compliance";
import type { EventType } from "@comp/core/events";
import { Option, Schema } from "effect";
import { versionHash } from "./adapters/types.ts";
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
  | "policy_drift"
  | "vendor_review"
  | "reconnect"
  | "customer_requirement"
  | "device_check"
  | "device_return"
  | "signin_lost";

export interface TaskRuleInfo {
  readonly id: TaskRuleId;
  /** The `subject_ref` prefix; null for a rule that moves tasks and opens none. */
  readonly prefix: string | null;
  /** The events that open, close or move its tasks. */
  readonly events: readonly EventType[];
  /** `tasks` for a core rule, else the source kind of the adapter that holds it. */
  readonly owner: "tasks" | SourceKind | LinkSourceKind;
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
    events: ["policy.review_due", "policy.published", "policy.unpublished", "policy.archived"],
    owner: "policy",
  },
  policy_drift: {
    id: "policy_drift",
    prefix: "policy_drift",
    events: [
      "policy.drift_detected",
      "policy.drift_resolved",
      "policy.published",
      "policy.unpublished",
      "policy.declined",
      "policy.archived",
    ],
    owner: "policy",
  },
  vendor_review: {
    id: "vendor_review",
    prefix: "vendor_report",
    events: [
      "vendor.review_due",
      "vendor.updated",
      "vendor.archived",
      "vendor_document.expiring",
      "vendor_document.expired",
      "vendor_document.analyzed",
    ],
    owner: "vendor",
  },
  reconnect: {
    id: "reconnect",
    prefix: "connection",
    events: ["vendor.connection_lost", "vendor.connected", "vendor.disconnected"],
    owner: "vendor",
  },
  customer_requirement: {
    id: "customer_requirement",
    prefix: "vendor_requirement",
    // Its assignee is the owner of the linked control: links come after the report's read.
    events: ["vendor_document.analyzed", "vendor_requirement.decided", "control_link.changed"],
    owner: "vendor_requirement",
  },
  device_check: {
    id: "device_check",
    prefix: "device",
    events: ["device.checked", "device.stale", "device.removed", "person.updated"],
    owner: "device",
  },
  device_return: {
    id: "device_return",
    prefix: "device_return",
    events: ["person.updated", "device.removed"],
    owner: "device",
  },
  signin_lost: {
    id: "signin_lost",
    prefix: "browser_signin",
    events: ["browser_signin.lost", "browser_signin.restored", "browser_signin.removed"],
    owner: "tasks",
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
    /** The risk's source: a vendor finding's acceptance asks to renew it or fix the finding. */
    readonly sourceKind?: string;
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
        title:
          facts.risk.sourceKind === "vendor_finding"
            ? `Renew or fix: ${facts.risk.title}`
            : `Review the accepted risk ${facts.risk.title}`,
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
  readonly trigger: "review_due" | "published" | "unpublished" | "archived";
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

/**
 * `policy.review_due` opens a review for the owner; a publish with a new review date closes it.
 * A policy that is not published (unpublished or archived) has nothing to review.
 */
export function planPolicyReview(facts: PolicyReviewFacts, now: Date): readonly TaskOp[] {
  const { policy } = facts;
  const subjectRef = policyReviewRef(policy.id);

  const due =
    policy.nextReviewAt !== null && addDays(policy.nextReviewAt, -POLICY_REVIEW_NOTICE_DAYS) <= now;

  if (policy.status !== "published" || !due) return [close("policy_review", subjectRef)];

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

// ─── Vendor review or report (vendor adapter) ────────────────────────────────────────────────

/** A report is due this many days before it expires (`vendor_document.expiring`, spec 9.3). */
export const REPORT_NOTICE_DAYS = 30;

const REPORT_TITLES: Readonly<Record<VendorDocumentKind, string>> = {
  soc2_type2: "SOC 2 report",
  soc2_type1: "SOC 2 report",
  iso27001: "ISO 27001 certificate",
  pentest_letter: "penetration test letter",
  dpa: "DPA",
  other: "report",
};

export interface VendorReviewFacts {
  readonly trigger:
    | "review_due"
    | "updated"
    | "archived"
    | "report_expiring"
    | "report_expired"
    | "report_analyzed";
  readonly vendor: {
    readonly id: string;
    readonly name: string;
    readonly status: VendorStatus;
    readonly ownerUserId: string | null;
    readonly reviewDueAt: Date | null;
  };
  /**
   * The vendor's latest SOC 2 report or ISO certificate with an expiry, and until when it is an
   * acceptable current report (9.3; null when it is not one). Absent: the vendor has none.
   */
  readonly report?: {
    readonly kind: VendorDocumentKind;
    readonly validUntil: Date;
    readonly acceptableUntil: Date | null;
  } | null;
  readonly workspaceOwnerUserId: string | null;
}

export const vendorReviewRef = (vendorId: string) => `vendor_report:${vendorId}`;

const OPENS_REVIEW: ReadonlySet<VendorReviewFacts["trigger"]> = new Set([
  "review_due",
  "report_expiring",
  "report_expired",
]);

/**
 * One task per vendor for its review or its report (8.4.1, 9.3). `vendor.review_due` opens a
 * review; a report that expires within 30 days, or has expired, opens a request for a new one.
 * Both go to the vendor owner. A new review date, or a read report that gives an acceptable
 * current report past the notice, closes it; so does archiving the vendor.
 */
export function planVendorReview(facts: VendorReviewFacts, now: Date): readonly TaskOp[] {
  const { vendor, report } = facts;
  const subjectRef = vendorReviewRef(vendor.id);
  const reviewDue = vendor.reviewDueAt !== null && vendor.reviewDueAt <= now;

  const reportDue =
    report !== undefined &&
    report !== null &&
    (report.acceptableUntil === null ||
      addDays(report.acceptableUntil, -REPORT_NOTICE_DAYS) <= now);

  if (vendor.status === "archived" || (!reviewDue && !reportDue)) {
    return [close("vendor_review", subjectRef)];
  }

  if (!OPENS_REVIEW.has(facts.trigger)) return [];

  const title =
    reviewDue || !report
      ? `Review ${vendor.name}`
      : `Request a new ${REPORT_TITLES[report.kind]} from ${vendor.name}`;

  return [
    {
      op: "ensure",
      task: {
        rule: "vendor_review",
        subjectRef,
        title,
        closesWhen: reviewDue
          ? "Closes when the vendor gets a new review date."
          : "Closes when a current report is uploaded and read.",
        assigneeUserId: vendor.ownerUserId ?? facts.workspaceOwnerUserId,
        dueAt: reviewDue || !report ? vendor.reviewDueAt : report.validUntil,
        priority: "normal",
        links: { vendorId: vendor.id },
      },
    },
  ];
}

// ─── Reconnect (vendor adapter, phase 2) ─────────────────────────────────────────────────────

/** Days a member has to reconnect a connection that needs it (8.4.1). */
export const RECONNECT_DAYS = 7;

export interface ReconnectFacts {
  readonly connectionId: string;
  /** Null when the connection is gone (disconnected). */
  readonly connection: {
    readonly vendorId: string;
    readonly vendorName: string;
    readonly status: ConnectionStatus;
    /** The member of a personal connection; null for a workspace connection. */
    readonly userId: string | null;
    /** When the connection last changed: for one that needs a reconnect, when it failed. */
    readonly updatedAt: Date;
  } | null;
  readonly vendorOwnerUserId: string | null;
  readonly workspaceOwnerUserId: string | null;
}

export const reconnectRef = (connectionId: string) => `connection:${connectionId}`;

/**
 * `vendor.connection_lost` opens one task per connection: for the member of a personal
 * connection, else the vendor owner, else the workspace owner, due in 7 days. A connection that
 * is active again (`vendor.connected`) or gone (`vendor.disconnected`) closes it.
 */
export function planReconnect(facts: ReconnectFacts): readonly TaskOp[] {
  const subjectRef = reconnectRef(facts.connectionId);
  const { connection } = facts;

  if (!connection || connection.status !== "needs_reconnect") {
    return [close("reconnect", subjectRef)];
  }

  return [
    {
      op: "ensure",
      task: {
        rule: "reconnect",
        subjectRef,
        title: `Reconnect ${connection.vendorName}`,
        closesWhen: "Closes when the connection is reconnected or removed.",
        assigneeUserId: connection.userId ?? facts.vendorOwnerUserId ?? facts.workspaceOwnerUserId,
        dueAt: addDays(connection.updatedAt, RECONNECT_DAYS),
        priority: "high",
        links: { vendorId: connection.vendorId },
      },
    },
  ];
}

// ─── Customer requirement (vendor_requirement adapter, phase 2) ──────────────────────────────

/** Days a member has to decide a customer requirement of a vendor report (8.4.1). */
export const CUSTOMER_REQUIREMENT_DAYS = 30;

export interface CustomerRequirementFacts {
  readonly requirementId: string;
  /** Null when the requirement is gone. */
  readonly requirement: {
    readonly text: string;
    readonly status: VendorRequirementStatus;
    readonly vendorId: string;
    readonly vendorName: string;
    readonly createdAt: Date;
  } | null;
  /** The linked in-scope control with the highest weight, if any. */
  readonly control: { readonly id: string; readonly ownerUserId: string | null } | null;
  readonly vendorOwnerUserId: string | null;
  readonly workspaceOwnerUserId: string | null;
}

export const customerRequirementRef = (requirementId: string) =>
  `vendor_requirement:${requirementId}`;

const shortText = (text: string, max = 120) => {
  const line = text.replace(/\s+/g, " ").trim();

  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

/**
 * One task per open customer requirement (CUEC) of a vendor report, for the owner of its linked
 * control, else the vendor owner, else the workspace owner, due 30 days after the report read. A
 * decision of `met` or `not_applicable` closes it.
 */
export function planCustomerRequirement(facts: CustomerRequirementFacts): readonly TaskOp[] {
  const subjectRef = customerRequirementRef(facts.requirementId);
  const { requirement } = facts;

  if (!requirement || requirement.status !== "open") {
    return [close("customer_requirement", subjectRef)];
  }

  return [
    {
      op: "ensure",
      task: {
        rule: "customer_requirement",
        subjectRef,
        title: `Meet ${requirement.vendorName}'s requirement: ${shortText(requirement.text)}`,
        closesWhen: "Closes when the requirement is marked met or not applicable.",
        assigneeUserId:
          facts.control?.ownerUserId ?? facts.vendorOwnerUserId ?? facts.workspaceOwnerUserId,
        dueAt: addDays(requirement.createdAt, CUSTOMER_REQUIREMENT_DAYS),
        priority: "normal",
        links: facts.control
          ? { vendorId: requirement.vendorId, controlId: facts.control.id }
          : { vendorId: requirement.vendorId },
      },
    },
  ];
}

// ─── Browser sign-in lost (ADR 0058) ─────────────────────────────────────────────────────────

/** Days the owner has to sign in again before a scheduled capture falls behind. */
export const SIGNIN_LOST_DAYS = 3;

export interface SigninLostFacts {
  readonly signinId: string;
  /** Null when the sign-in was removed. */
  readonly signin: {
    readonly label: string;
    readonly status: "active" | "needs_login" | "paused";
    readonly ownerUserId: string | null;
    /** When it last needed a sign-in. */
    readonly lostAt: Date | null;
  } | null;
  readonly workspaceOwnerUserId: string | null;
}

export const signinLostRef = (signinId: string) => `browser_signin:${signinId}`;

/**
 * `browser_signin.lost` opens one task per sign-in for its owner, else the workspace owner, due
 * in 3 days: its scheduled captures wait until someone signs in again. Saving it again
 * (`browser_signin.restored`) or removing it closes the task.
 */
export function planSigninLost(facts: SigninLostFacts): readonly TaskOp[] {
  const subjectRef = signinLostRef(facts.signinId);
  const { signin } = facts;

  if (!signin || signin.status !== "needs_login") return [close("signin_lost", subjectRef)];

  return [
    {
      op: "ensure",
      task: {
        rule: "signin_lost",
        subjectRef,
        title: `Sign in to ${signin.label} again`,
        closesWhen:
          "Closes when someone signs in again in Comp AI's browser, or the sign-in is removed.",
        assigneeUserId: signin.ownerUserId ?? facts.workspaceOwnerUserId,
        dueAt: signin.lostAt ? addDays(signin.lostAt, SIGNIN_LOST_DAYS) : null,
        priority: "high",
        links: {},
      },
    },
  ];
}

// ─── Task kinds and items (ADR 0059) ─────────────────────────────────────────────────────────

/**
 * A hub task is one task per kind of work, such as "Publish and approve policies". The rules
 * above still plan per subject; each subject is an item of its kind's task, kept in the task's
 * `items` column, never a task of its own. `TaskWriter` adds and removes items as the rules'
 * operations come in, opens the task with its first item and closes it with its last. The title
 * and closing line below are the fixed text: the `task-words` listener asks the AI Gateway for
 * better words once the items change.
 */

export const TASK_KIND_PREFIX = "kind:";

export interface TaskKind {
  /** The kind's key; its task's `subject_ref` is `kind:<key>`. */
  readonly key: string;
  readonly title: string;
  readonly closesWhen: string;
}

/** A failing source's item, by the kind of source. */
const FAIL_SIGNAL_KINDS = new Map<string, readonly [string, string]>([
  [
    "policy",
    [
      "Publish and approve policies",
      "Closes when every policy below is published, approved and inside its review date.",
    ],
  ],
  [
    "vendor",
    [
      "Finish vendor reviews",
      "Closes when every vendor below is reviewed and has a current report.",
    ],
  ],
  [
    "vendor_finding",
    [
      "Fix cloud scan findings",
      "Closes when a scan shows each finding below fixed, or its risk is accepted.",
    ],
  ],
  [
    "pentest_finding",
    [
      "Fix penetration test findings",
      "Closes when a retest shows each finding below fixed, or its risk is accepted.",
    ],
  ],
  ["pentest_run", ["Run penetration tests", "Closes when each test below passes."]],
  [
    "risk_acceptance",
    ["Renew accepted risks", "Closes when each risk below is accepted again or closed."],
  ],
  [
    "risk_register",
    [
      "Complete the risk register",
      "Closes when every open risk has an owner, a treatment and a review date.",
    ],
  ],
]);

const PERSON_CHECK_KINDS: Readonly<Record<WorkforceKind, readonly [string, string]>> = {
  background_check: [
    "Run background checks",
    "Closes when everyone below has a background check recorded.",
  ],
  policy_acknowledgement: [
    "Collect policy acknowledgements",
    "Closes when everyone below has acknowledged the published policies.",
  ],
  security_awareness: [
    "Complete security awareness training",
    "Closes when everyone below has completed the training.",
  ],
  departure: ["Finish departures", "Closes when every departure below is recorded."],
};

const RULE_KINDS: Readonly<
  Record<
    Exclude<TaskRuleId, "fail_signal" | "person_check" | "owner_change">,
    readonly [string, string]
  >
> = {
  evidence_due: ["Add and renew evidence", "Closes when every item below has a current proof."],
  acceptance_expiry: [
    "Review expiring risk acceptances",
    "Closes when each risk below is accepted again or closed.",
  ],
  policy_review: [
    "Review policies",
    "Closes when every policy below is published with a new review date.",
  ],
  policy_drift: [
    "Update policies to match your tools",
    "Closes when every policy below names the tools you use.",
  ],
  vendor_review: [
    "Review vendors and their reports",
    "Closes when every vendor below has a new review date or a current report.",
  ],
  reconnect: ["Reconnect apps", "Closes when every connection below is reconnected or removed."],
  customer_requirement: [
    "Meet vendors' customer requirements",
    "Closes when every requirement below is marked met or not applicable.",
  ],
  device_check: ["Fix device checks", "Closes when every device below passes its checks."],
  device_return: [
    "Collect devices from people who left",
    "Closes when every device below is collected or wiped.",
  ],
  signin_lost: [
    "Sign in again for scheduled captures",
    "Closes when someone signs in again to every site below, or its sign-in is removed.",
  ],
};

const RULE_BY_PREFIX: ReadonlyMap<string, TaskRuleId> = new Map(
  Object.values(TASK_RULES).flatMap((rule): [string, TaskRuleId][] =>
    rule.prefix ? [[rule.prefix, rule.id]] : [],
  ),
);

/** Whether a `subject_ref` is a kind task's. */
export const isTaskKindRef = (subjectRef: string | null | undefined) =>
  subjectRef?.startsWith(TASK_KIND_PREFIX) ?? false;

export const taskKindRef = (key: string) => `${TASK_KIND_PREFIX}${key}`;

/**
 * The kind of an item's `subject_ref`; null for a kind task's own, or one no rule owns. Failing
 * sources go by source kind and person checks by check kind; every other rule is one kind.
 */
export function taskKindOf(subjectRef: string | null | undefined): TaskKind | null {
  if (!subjectRef || isTaskKindRef(subjectRef)) return null;

  const [prefix = "", second = "", third = ""] = subjectRef.split(":");
  const rule = RULE_BY_PREFIX.get(prefix);

  if (!rule || rule === "owner_change") return null;

  if (rule === "fail_signal") {
    const [title, closesWhen] = FAIL_SIGNAL_KINDS.get(second) ?? [
      "Fix failing checks",
      "Closes when each check below passes, or its risk is accepted.",
    ];

    return { key: `${rule}:${second}`, title, closesWhen };
  }

  if (rule === "person_check") {
    const kind = WORKFORCE_KINDS.find((entry) => entry === third);

    if (!kind) return null;

    const [title, closesWhen] = PERSON_CHECK_KINDS[kind];

    return { key: `${rule}:${kind}`, title, closesWhen };
  }

  const [title, closesWhen] = RULE_KINDS[rule];

  return { key: rule, title, closesWhen };
}

/** The kind a `kind:<key>` task stands for; null for any other `subject_ref`. */
export function taskKindByRef(subjectRef: string | null | undefined): TaskKind | null {
  if (!subjectRef || !isTaskKindRef(subjectRef)) return null;

  const key = subjectRef.slice(TASK_KIND_PREFIX.length);
  const [rule = "", sub = ""] = key.split(":");
  const prefix = Object.values(TASK_RULES).find((entry) => entry.id === rule)?.prefix;

  if (!prefix) return null;

  // A sample item of the kind gives the same definition.
  const sample =
    rule === "fail_signal"
      ? `${prefix}:${sub}:_`
      : rule === "person_check"
        ? `${prefix}:_:${sub}`
        : `${prefix}:_`;

  const found = taskKindOf(sample);

  return found?.key === key ? found : null;
}

const PRIORITY_RANK: readonly TaskPriority[] = ["urgent", "high", "normal", "low"];

/** The most urgent of some priorities; `low` for none. */
export function topPriority(priorities: readonly string[]): TaskPriority {
  return PRIORITY_RANK.find((level) => priorities.includes(level)) ?? "low";
}

/**
 * One open record of a kind task, as its `items` column stores it (snake case, as it syncs).
 * Times are ISO strings.
 */
export const TaskItem = Schema.Struct({
  ref: Schema.String,
  title: Schema.String,
  closes_when: Schema.String,
  assignee_user_id: Schema.NullOr(Schema.String),
  due_at: Schema.NullOr(Schema.String),
  priority: Schema.String,
  opened_at: Schema.String,
  control_id: Schema.NullOr(Schema.String),
  evidence_id: Schema.NullOr(Schema.String),
  risk_id: Schema.NullOr(Schema.String),
  person_id: Schema.NullOr(Schema.String),
  vendor_id: Schema.NullOr(Schema.String),
  policy_id: Schema.NullOr(Schema.String),
});

export type TaskItem = typeof TaskItem.Type;

const decodeItems = Schema.decodeUnknownOption(Schema.Array(TaskItem));

/** A stored `items` value, as read from the database or a shape; unreadable reads as none. */
type StoredItems = Parameters<typeof decodeItems>[0];

export const itemsOfValue = (value: StoredItems): readonly TaskItem[] =>
  Option.getOrElse(decodeItems(value), () => []);

/** Every item for one assignee, as when a member reassigns the task. */
export function assignItems(
  items: readonly TaskItem[],
  assigneeUserId: string | null,
): readonly TaskItem[] {
  const next: TaskItem[] = [];

  for (const item of items) next.push({ ...item, assignee_user_id: assigneeUserId });

  return next;
}

/** An item's open time, so rules that count from when a task opened keep their dates. */
export const openedAt = (item: TaskItem) => new Date(item.opened_at);

type ItemOp = Exclude<TaskOp, { op: "reassign" }>;

export interface ItemChanges {
  readonly items: readonly TaskItem[];
  readonly opened: number;
  readonly closed: number;
  /** Whether an item came or went: the task's words are then written again. */
  readonly changed: boolean;
}

/**
 * A kind task's items after its rules' operations, in order. An item keeps its open time, and
 * the assignee a member may have chosen, unless it moves to another control: then it goes to
 * that control's owner, as an owner change does. A close removes the item.
 */
export function applyItemOps(
  items: readonly TaskItem[],
  ops: readonly ItemOp[],
  now: Date,
): ItemChanges {
  const byRef = new Map(items.map((item) => [item.ref, item]));
  let opened = 0;
  let closed = 0;

  for (const op of ops) {
    if (op.op === "close") {
      if (byRef.delete(op.subjectRef)) closed += 1;

      continue;
    }

    const { task } = op;
    const known = byRef.get(task.subjectRef);
    const controlId = task.links.controlId ?? known?.control_id ?? null;

    const moved =
      known !== undefined && task.links.controlId !== undefined && known.control_id !== controlId;

    if (!known) opened += 1;

    byRef.set(task.subjectRef, {
      ref: task.subjectRef,
      title: task.title,
      closes_when: task.closesWhen,
      assignee_user_id: known && !moved ? known.assignee_user_id : task.assigneeUserId,
      due_at: task.dueAt ? task.dueAt.toISOString() : null,
      priority: task.priority,
      opened_at: known?.opened_at ?? now.toISOString(),
      control_id: controlId,
      evidence_id: task.links.evidenceId ?? known?.evidence_id ?? null,
      risk_id: task.links.riskId ?? known?.risk_id ?? null,
      person_id: task.links.personId ?? known?.person_id ?? null,
      vendor_id: task.links.vendorId ?? known?.vendor_id ?? null,
      policy_id: task.links.policyId ?? known?.policy_id ?? null,
    });
  }

  const next = [...byRef.values()].toSorted(
    (a, b) =>
      (a.due_at ?? "~").localeCompare(b.due_at ?? "~") ||
      a.opened_at.localeCompare(b.opened_at) ||
      a.ref.localeCompare(b.ref),
  );

  const before = new Set(items.map((item) => item.ref));

  return {
    items: next,
    opened,
    closed,
    changed: next.length !== before.size || next.some((item) => !before.has(item.ref)),
  };
}

/** Moves the items of a control to its new owner (Owner change); null when none moved. */
export function reassignItems(
  items: readonly TaskItem[],
  controlId: string,
  assigneeUserId: string | null,
): readonly TaskItem[] | null {
  if (
    !items.some((item) => item.control_id === controlId && item.assignee_user_id !== assigneeUserId)
  ) {
    return null;
  }

  return items.map((item) =>
    item.control_id === controlId ? { ...item, assignee_user_id: assigneeUserId } : item,
  );
}

/** What a kind task shows from its items: the earliest due date and the most urgent priority. */
export function kindTaskFigures(items: readonly TaskItem[]) {
  return {
    priority: topPriority(items.map((item) => item.priority)),
    dueAt: items.reduce<string | null>(
      (min, item) =>
        item.due_at !== null && (min === null || item.due_at < min) ? item.due_at : min,
      null,
    ),
    /** Who takes the task when it opens: the first item's assignee, by due date. */
    assigneeUserId: items.find((item) => item.assignee_user_id)?.assignee_user_id ?? null,
  };
}

/**
 * What the words of a kind task were written for: its items' refs and titles. The `task-words`
 * listener writes again only when this changes.
 */
export const wordsBasisOf = (items: readonly TaskItem[]) =>
  versionHash(items.map((item) => `${item.ref}\t${item.title}`).toSorted());
