import { TASK_EVENTS } from "@comp/compliance/adapters";
import { evidenceState, isCountingCheck } from "@comp/compliance/state";
import {
  acceptanceExpiryRef,
  type FailSignalFacts,
  planAcceptanceExpiry,
  planEvidenceDue,
  planFailSignal,
  planOwnerChange,
  planPersonChecks,
  planPolicyReview,
  planVendorReview,
  type TaskOp,
} from "@comp/compliance/tasks";
import {
  EVIDENCE_FREQUENCIES,
  isOneOf,
  PERSON_CHECK_KINDS,
  PERSON_CHECK_STATUSES,
  PERSON_STATUSES,
  POLICY_STATUSES,
  SEVERITIES,
  SIGNAL_OUTCOMES,
  VENDOR_STATUSES,
} from "@comp/core/compliance";
import type { HubEvent } from "@comp/core/events";
import { workspaceOwner } from "../../compliance/context.ts";
import type { DbTx } from "../../txid.ts";
import type { Listener, ListenerCtx } from "../listener.ts";
import { step, unique } from "./run.ts";

/**
 * `tasks` (spec 8.4.1): the core task rules and every adapter's task rules, as the pure planners
 * of `@comp/compliance/tasks` over current rows, applied through `TaskWriter`. Each rule has its
 * own `subject_ref` prefix, so a rule and subject never get two tasks.
 */

const DAY_MS = 86_400_000;

// ─── Facts ───────────────────────────────────────────────────────────────────────────────────

/** What a member reads for a source, and who owns it. */
async function sourceFacts(tx: DbTx, workspaceId: string, kind: string, id: string) {
  switch (kind) {
    case "vendor": {
      const vendor = await tx.orm.public.Vendor.where({ workspaceId, id }).first();

      return { title: vendor?.name ?? "a vendor", ownerUserId: vendor?.ownerUserId ?? null };
    }

    case "policy": {
      const policy = await tx.orm.public.Policy.where({ workspaceId, id }).first();

      return { title: policy?.name ?? "a policy", ownerUserId: policy?.ownerUserId ?? null };
    }

    case "risk_acceptance": {
      const acceptance = await tx.orm.public.RiskAcceptance.where({ workspaceId, id }).first();

      const risk = acceptance
        ? await tx.orm.public.Risk.where({ workspaceId, id: acceptance.riskId }).first()
        : null;

      return {
        title: risk ? `the accepted risk ${risk.title}` : "an accepted risk",
        ownerUserId: risk?.ownerUserId ?? null,
      };
    }

    case "risk_register":
      return { title: "the risk register", ownerUserId: null };
    default:
      return { title: `${kind.replaceAll("_", " ")} ${id}`, ownerUserId: null };
  }
}

async function failSignalOps(ctx: ListenerCtx, sourceKind: string, sourceId: string) {
  const { tx, workspaceId } = ctx;

  const rows = await tx.orm.public.ControlSignal.where({ workspaceId, sourceKind, sourceId })
    .select("outcome", "severity", "fixBy", "scfControlId")
    .all();

  const controls =
    rows.length === 0
      ? []
      : await tx.orm.public.Control.where({ workspaceId })
          .where((row) => row.scfId.in(rows.map((signal) => signal.scfControlId)))
          .select("id", "scfId", "ownerUserId", "weight", "inScope")
          .all();

  const source = await sourceFacts(tx, workspaceId, sourceKind, sourceId);

  const facts: FailSignalFacts = {
    sourceKind,
    sourceId,
    sourceTitle: source.title,
    sourceOwnerUserId: source.ownerUserId,
    workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
    signals: rows.flatMap((signal) => {
      if (!isOneOf(SIGNAL_OUTCOMES, signal.outcome)) return [];

      const control = controls.find((row) => row.scfId === signal.scfControlId);

      return [
        {
          outcome: signal.outcome,
          severity:
            signal.severity !== null && isOneOf(SEVERITIES, signal.severity)
              ? signal.severity
              : null,
          fixBy: signal.fixBy,
          control: control
            ? {
                id: control.id,
                ownerUserId: control.ownerUserId,
                weight: control.weight,
                inScope: control.inScope,
              }
            : null,
        },
      ];
    }),
  };

  return planFailSignal(facts);
}

async function evidenceDueOps(ctx: ListenerCtx, evidenceId: string, trigger: "due" | "proof") {
  const { tx, workspaceId, now } = ctx;
  const evidence = await tx.orm.public.Evidence.where({ workspaceId, id: evidenceId }).first();

  if (!evidence || !isOneOf(EVIDENCE_FREQUENCIES, evidence.frequency)) return [];

  // The status from the proofs themselves: `control-state` may not have written it yet.
  const proofs = await tx.orm.public.EvidenceProof.where({ workspaceId, evidenceId })
    .select("revokedAt", "validUntil")
    .all();

  const derived = evidenceState(proofs, evidence.frequency, now);

  const first = await tx.orm.public.EvidenceControl.where({ workspaceId, evidenceId })
    .orderBy((row) => row.controlId.asc())
    .first();

  const control = first
    ? await tx.orm.public.Control.where({ workspaceId, id: first.controlId }).first()
    : null;

  return planEvidenceDue({
    trigger,
    evidence: {
      id: evidence.id,
      name: evidence.name,
      applicable: evidence.notApplicableReason === null,
      paused: evidence.automationPausedAt !== null,
      status: derived.status,
      validUntil: derived.validUntil,
      ownerUserId: evidence.ownerUserId,
    },
    firstControl: control ? { id: control.id, ownerUserId: control.ownerUserId } : null,
  });
}

async function acceptanceOps(
  ctx: ListenerCtx,
  riskId: string,
  trigger: "expiring" | "accepted" | "closed",
) {
  const { tx, workspaceId, now } = ctx;
  const risk = await tx.orm.public.Risk.where({ workspaceId, id: riskId }).first();

  if (!risk) {
    const close: TaskOp = {
      op: "close",
      rule: "acceptance_expiry",
      subjectRef: acceptanceExpiryRef(riskId),
    };

    return [close];
  }

  const live = await tx.orm.public.RiskAcceptance.where({ workspaceId, riskId })
    .where((row) => row.revokedAt.isNull())
    .orderBy((row) => row.expiresAt.desc())
    .first();

  const expiresAt = live && live.expiresAt > now ? live.expiresAt : null;

  // A new acceptance that outlasts the notice ends the task; one still about to expire keeps it.
  const effective =
    trigger === "accepted" && expiresAt && expiresAt.getTime() - now.getTime() <= 14 * DAY_MS
      ? "expiring"
      : trigger;

  return planAcceptanceExpiry({
    trigger: effective,
    risk: {
      id: risk.id,
      title: risk.title,
      ownerUserId: risk.ownerUserId,
      open: risk.status === "open" && risk.archivedAt === null,
    },
    expiresAt,
    workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
  });
}

/**
 * A person's checks as the person check rule reads them. Policy acknowledgements count only
 * when they cover every published version; with no published policy there is nothing to
 * acknowledge, which counts as done.
 */
async function personCheckOps(ctx: ListenerCtx, personId: string) {
  const { tx, workspaceId, now } = ctx;
  const person = await tx.orm.public.Person.where({ workspaceId, id: personId }).first();

  if (!person) return [];

  const manager = person.managerPersonId
    ? await tx.orm.public.Person.where({ workspaceId, id: person.managerPersonId }).first()
    : null;

  const rows = await tx.orm.public.PersonCheck.where({ workspaceId, personId })
    .select("kind", "subjectId", "status", "validUntil")
    .all();

  const checks = rows.flatMap((row) =>
    isOneOf(PERSON_CHECK_KINDS, row.kind) && isOneOf(PERSON_CHECK_STATUSES, row.status)
      ? [
          {
            kind: row.kind,
            subjectId: row.subjectId,
            status: row.status,
            validUntil: row.validUntil,
          },
        ]
      : [],
  );

  const published = await tx.orm.public.Policy.where({ workspaceId, status: "published" })
    .select("publishedVersionId")
    .all();

  const versions = published.flatMap((policy) =>
    policy.publishedVersionId ? [policy.publishedVersionId] : [],
  );

  const acks = checks.filter(
    (check) => check.kind === "policy_acknowledgement" && isCountingCheck(check, now),
  );

  const acknowledged =
    versions.length === 0 ||
    acks.some((check) => check.subjectId === null && check.status === "exempt") ||
    versions.every((version) => acks.some((check) => check.subjectId === version));

  const counted = [
    ...checks.filter((check) => check.kind !== "policy_acknowledgement"),
    ...(acknowledged
      ? [{ kind: "policy_acknowledgement" as const, status: "passed" as const, validUntil: null }]
      : []),
  ];

  const status = isOneOf(PERSON_STATUSES, person.status) ? person.status : "active";

  return planPersonChecks(
    {
      person: {
        id: person.id,
        name: person.name,
        // An archived person leaves every scope, which closes their tasks.
        status: person.archivedAt === null ? status : "left",
        leftAt: person.archivedAt === null ? person.leftAt : null,
        startedAt: person.startedAt,
        createdAt: person.createdAt,
        managerUserId: manager?.userId ?? null,
      },
      checks: counted,
      workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
    },
    now,
  );
}

async function policyReviewOps(
  ctx: ListenerCtx,
  policyId: string,
  trigger: "review_due" | "published" | "archived",
) {
  const { tx, workspaceId, now } = ctx;
  const policy = await tx.orm.public.Policy.where({ workspaceId, id: policyId }).first();

  if (!policy) return [];

  return planPolicyReview(
    {
      trigger,
      policy: {
        id: policy.id,
        name: policy.name,
        status: isOneOf(POLICY_STATUSES, policy.status) ? policy.status : "draft",
        ownerUserId: policy.ownerUserId,
        nextReviewAt: policy.nextReviewAt,
      },
      workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
    },
    now,
  );
}

async function vendorReviewOps(
  ctx: ListenerCtx,
  vendorId: string,
  trigger: "review_due" | "updated" | "archived",
) {
  const { tx, workspaceId, now } = ctx;
  const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: vendorId }).first();

  if (!vendor) return [];

  return planVendorReview(
    {
      trigger,
      vendor: {
        id: vendor.id,
        name: vendor.name,
        status: isOneOf(VENDOR_STATUSES, vendor.status) ? vendor.status : "in_review",
        ownerUserId: vendor.ownerUserId,
        reviewDueAt: vendor.reviewDueAt,
      },
      workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
    },
    now,
  );
}

// ─── Events to rules ─────────────────────────────────────────────────────────────────────────

/** The task operations of one event, over every rule that lists its type. */
async function opsOf(ctx: ListenerCtx, event: HubEvent): Promise<readonly TaskOp[]> {
  const { tx, workspaceId } = ctx;

  switch (event.type) {
    case "control_signal.changed": {
      const signal = await tx.orm.public.ControlSignal.where({
        workspaceId,
        id: event.subjectId,
      }).first();

      return signal ? failSignalOps(ctx, signal.sourceKind, signal.sourceId) : [];
    }

    case "evidence.due":
      return evidenceDueOps(ctx, event.subjectId, "due");
    case "evidence_proof.added":
      return evidenceDueOps(ctx, event.payload.evidenceId, "proof");
    case "risk_acceptance.expiring":
      return acceptanceOps(ctx, event.payload.riskId, "expiring");
    case "risk.accepted":
      return acceptanceOps(ctx, event.payload.riskId, "accepted");
    case "risk.closed":
      return acceptanceOps(ctx, event.subjectId, "closed");
    case "control.updated": {
      if (event.payload.change !== "owner") return [];

      const control = await tx.orm.public.Control.where({
        workspaceId,
        id: event.subjectId,
      }).first();

      return control ? planOwnerChange(control.id, control.ownerUserId) : [];
    }

    case "person.added":
    case "person.updated":
      return personCheckOps(ctx, event.subjectId);
    case "person_check.decided":
    case "person_check.expired": {
      const check = await tx.orm.public.PersonCheck.where({
        workspaceId,
        id: event.subjectId,
      }).first();

      return check ? personCheckOps(ctx, check.personId) : [];
    }

    case "policy.review_due":
      return policyReviewOps(ctx, event.subjectId, "review_due");
    case "policy.published":
      return policyReviewOps(ctx, event.subjectId, "published");
    case "policy.archived":
      return policyReviewOps(ctx, event.subjectId, "archived");
    case "vendor.review_due":
      return vendorReviewOps(ctx, event.subjectId, "review_due");
    case "vendor.updated":
      return vendorReviewOps(ctx, event.subjectId, "updated");
    case "vendor.archived":
      return vendorReviewOps(ctx, event.subjectId, "archived");
    default:
      return [];
  }
}

/** Every rule over current rows, for reconcile: opens what is due, closes what is done. */
async function reconcileOps(ctx: ListenerCtx): Promise<readonly TaskOp[]> {
  const { tx, workspaceId } = ctx;
  const ops: TaskOp[] = [];

  const people = await tx.orm.public.Person.where({ workspaceId }).select("id").all();

  for (const person of people) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one person after another.
    ops.push(...(await personCheckOps(ctx, person.id)));
  }

  const signals = await tx.orm.public.ControlSignal.where({ workspaceId })
    .select("sourceKind", "sourceId")
    .all();

  for (const key of unique(signals.map((signal) => `${signal.sourceKind}\n${signal.sourceId}`))) {
    const [kind = "", id = ""] = key.split("\n");

    // oxlint-disable-next-line no-await-in-loop -- reads, one source after another.
    ops.push(...(await failSignalOps(ctx, kind, id)));
  }

  const open = await tx.orm.public.Task.where({ workspaceId })
    .where((row) => row.producer.like("hub:%"))
    .where((row) => row.status.in(["open", "in_progress"]))
    .select("subjectRef", "evidenceId", "riskId")
    .all();

  for (const task of open) {
    if (task.subjectRef?.startsWith("evidence:") && task.evidenceId) {
      // oxlint-disable-next-line no-await-in-loop -- reads, one task after another.
      ops.push(...(await evidenceDueOps(ctx, task.evidenceId, "proof")));
    }

    if (task.subjectRef?.startsWith("risk_acceptance:") && task.riskId) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      ops.push(...(await acceptanceOps(ctx, task.riskId, "accepted")));
    }
  }

  const policies = await tx.orm.public.Policy.where({ workspaceId }).select("id").all();

  for (const policy of policies) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one policy after another.
    ops.push(...(await policyReviewOps(ctx, policy.id, "review_due")));
  }

  const vendors = await tx.orm.public.Vendor.where({ workspaceId }).select("id").all();

  for (const vendor of vendors) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one vendor after another.
    ops.push(...(await vendorReviewOps(ctx, vendor.id, "review_due")));
  }

  return ops;
}

export const tasks: Listener = {
  id: "tasks",
  version: 1,
  events: TASK_EVENTS,
  emits: ["task.created", "task.completed"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step("tasks", async () => {
      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- one event after another, in order.
        await ctx.writers.tasks.apply(ctx, await opsOf(ctx, event));
      }
    }),
  reconcile: (_workspaceId, ctx) =>
    step("tasks", async () => {
      await ctx.writers.tasks.apply(ctx, await reconcileOps(ctx));
    }),
};
