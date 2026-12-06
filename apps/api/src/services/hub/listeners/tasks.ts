import { TASK_EVENTS } from "@comp/compliance/adapters";
import { evidenceState, isCountingCheck } from "@comp/compliance/state";
import {
  acceptanceExpiryRef,
  type FailSignalFacts,
  planAcceptanceExpiry,
  planEvidenceDue,
  planFailSignal,
  planOwnerChange,
  planSigninLost,
  planPersonChecks,
  planPolicyReview,
  type PolicyReviewFacts,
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
} from "@comp/core/compliance";
import type { HubEvent } from "@comp/core/events";
import { workspaceOwner } from "../../compliance/context.ts";
import { deviceReconcileOps, deviceTaskOps } from "../../devices/tasks.ts";
import type { DbTx } from "../../txid.ts";
import { reportTaskOps, vendorReviewTaskOps } from "../../vendor-report-tasks.ts";
import {
  connectionOfEvent,
  documentRequirementTaskOps,
  findingSourceFacts,
  reconnectTaskOps,
  requirementTaskOps,
} from "../../vendor-findings-tasks.ts";
import { DUE_SOON_DAYS } from "../clock.ts";
import { advisoryLock, sharedAdvisoryLock } from "../writers/columns.ts";
import { openItems, retireOldTasks } from "../writers/tasks.ts";
import type { Listener, ListenerCtx } from "../listener.ts";
import { policyDriftReconcileOps, policyDriftTaskOps } from "./policy-drift-tasks.ts";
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

    case "vendor_finding":
      return findingSourceFacts(tx, workspaceId, id);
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

/**
 * The Evidence due rule for one item. `reconcile` plans it as the clock would have: an item that
 * is due soon or expired gets its task, so a clock gap longer than its window loses nothing.
 */
async function evidenceDueOps(
  ctx: ListenerCtx,
  evidenceId: string,
  trigger: "due" | "proof" | "reconcile",
) {
  const { tx, workspaceId, now } = ctx;
  const evidence = await tx.orm.public.Evidence.where({ workspaceId, id: evidenceId }).first();

  if (!evidence || !isOneOf(EVIDENCE_FREQUENCIES, evidence.frequency)) return [];

  // The status from the proofs themselves: `control-state` may not have written it yet.
  const proofs = await tx.orm.public.EvidenceProof.where({ workspaceId, evidenceId })
    .select("revokedAt", "validUntil")
    .all();

  const derived = evidenceState(proofs, evidence.frequency, now);

  const due = derived.status === "due_soon" || derived.status === "expired";

  const first = await tx.orm.public.EvidenceControl.where({ workspaceId, evidenceId })
    .orderBy((row) => row.controlId.asc())
    .first();

  const control = first
    ? await tx.orm.public.Control.where({ workspaceId, id: first.controlId }).first()
    : null;

  return planEvidenceDue({
    trigger: trigger === "reconcile" ? (due ? "due" : "proof") : trigger,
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

/**
 * The Acceptance expiry rule for one risk (8.4.1). The task stays open once the acceptance has
 * lapsed: only a new acceptance that outlasts the notice, or the risk's close, ends it.
 * `reconcile` plans it from the live acceptance as the clock and the events would have.
 */
async function acceptanceOps(
  ctx: ListenerCtx,
  riskId: string,
  trigger: "expiring" | "accepted" | "closed" | "reconcile",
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

  const open = risk.status === "open" && risk.archivedAt === null;

  // Reconcile with no live acceptance has nothing to open; a closed risk still closes its task.
  if (trigger === "reconcile" && !live && open) return [];

  const expiresAt = live?.expiresAt ?? null;

  // An acceptance that has lapsed, or expires within the notice, keeps the task; a new one that
  // outlasts the notice ends it.
  const inNotice =
    expiresAt !== null && expiresAt.getTime() - now.getTime() <= DUE_SOON_DAYS * DAY_MS;

  const effective =
    (trigger === "accepted" || trigger === "reconcile") && inNotice
      ? "expiring"
      : trigger === "reconcile"
        ? "accepted"
        : trigger;

  // A finding's risk is renewed or fixed on its check and resource (spec 9.1.6), whatever the
  // risk's own title says.
  const title =
    risk.sourceKind === "vendor_finding" && risk.sourceId
      ? (await findingSourceFacts(tx, workspaceId, risk.sourceId)).title
      : risk.title;

  return planAcceptanceExpiry({
    trigger: effective,
    risk: {
      id: risk.id,
      title,
      ownerUserId: risk.ownerUserId,
      open,
      sourceKind: risk.sourceKind,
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

/** The policy event each review plan answers. */
const POLICY_REVIEW_TRIGGERS = {
  "policy.review_due": "review_due",
  "policy.published": "published",
  "policy.unpublished": "unpublished",
  "policy.archived": "archived",
} as const satisfies Record<string, PolicyReviewFacts["trigger"]>;

async function policyReviewOps(
  ctx: ListenerCtx,
  policyId: string,
  trigger: PolicyReviewFacts["trigger"],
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

// ─── Locks ───────────────────────────────────────────────────────────────────────────────────

/**
 * Spec 8.3: a writer locks what it recomputes before it reads. Each delivery holds the
 * workspace's tasks lock shared and the subject's lock alone, then reads the facts and applies
 * them in the same transaction. So two deliveries for one subject (two signals of one source, a
 * person and their check) plan one after the other, each from facts the other committed.
 * Reconcile holds the workspace's lock alone: no delivery runs beside it.
 */
const workspaceLock = (workspaceId: string) => `${workspaceId}:tasks`;

async function lockSubject(ctx: ListenerCtx, subject: string) {
  await advisoryLock(ctx.tx, `${ctx.workspaceId}:tasks:${subject}`);
}

/** The Customer requirement rule for one requirement, under its report's lock. */
async function requirementOps(ctx: ListenerCtx, requirementId: string) {
  const { tx, workspaceId } = ctx;

  // A requirement's report never changes, so it is read before the report's lock.
  const requirement = await tx.orm.public.VendorRequirement.where({
    workspaceId,
    id: requirementId,
  })
    .select("vendorDocumentId")
    .first();

  await lockSubject(
    ctx,
    requirement?.vendorDocumentId
      ? `vendor_document:${requirement.vendorDocumentId}`
      : `vendor_requirement:${requirementId}`,
  );

  return requirementTaskOps(tx, workspaceId, requirementId);
}

// ─── Events to rules ─────────────────────────────────────────────────────────────────────────

const deviceCtx = (ctx: ListenerCtx) => ({
  tx: ctx.tx,
  workspaceId: ctx.workspaceId,
  now: ctx.now,
  lock: (subject: string) => lockSubject(ctx, subject),
});

/** The task operations of one event, over every rule that lists its type. */
async function opsOf(ctx: ListenerCtx, event: HubEvent): Promise<readonly TaskOp[]> {
  const { tx, workspaceId } = ctx;

  switch (event.type) {
    case "control_signal.changed": {
      // A signal's source never changes, so it is read before the source's lock.
      const signal = await tx.orm.public.ControlSignal.where({
        workspaceId,
        id: event.subjectId,
      }).first();

      if (!signal) return [];

      // A requirement's signal follows its links: its Customer requirement task goes to the
      // owner of the linked control, which Jev may link after the report's read.
      if (signal.sourceKind === "vendor_requirement") {
        return requirementOps(ctx, signal.sourceId);
      }

      await lockSubject(ctx, `signal:${signal.sourceKind}:${signal.sourceId}`);

      return failSignalOps(ctx, signal.sourceKind, signal.sourceId);
    }

    case "control_link.changed":
      return event.payload.sourceKind === "vendor_requirement"
        ? requirementOps(ctx, event.subjectId)
        : [];

    case "evidence.due":
      await lockSubject(ctx, `evidence:${event.subjectId}`);

      return evidenceDueOps(ctx, event.subjectId, "due");
    case "evidence_proof.added":
      await lockSubject(ctx, `evidence:${event.payload.evidenceId}`);

      return evidenceDueOps(ctx, event.payload.evidenceId, "proof");
    case "risk_acceptance.expiring":
      await lockSubject(ctx, `risk:${event.payload.riskId}`);

      return acceptanceOps(ctx, event.payload.riskId, "expiring");
    case "risk.accepted":
      await lockSubject(ctx, `risk:${event.payload.riskId}`);

      return acceptanceOps(ctx, event.payload.riskId, "accepted");
    case "risk.closed":
      await lockSubject(ctx, `risk:${event.subjectId}`);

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
      await lockSubject(ctx, `person:${event.subjectId}`);

      return personCheckOps(ctx, event.subjectId);
    case "person.updated":
      await lockSubject(ctx, `person:${event.subjectId}`);

      return [
        ...(await personCheckOps(ctx, event.subjectId)),
        ...(await deviceTaskOps(deviceCtx(ctx), event)),
      ];
    case "device.checked":
    case "device.removed":
    case "device.stale":
      return deviceTaskOps(deviceCtx(ctx), event);
    case "person_check.decided":
    case "person_check.expired": {
      // A check's person never changes, so it is read before the person's lock.
      const check = await tx.orm.public.PersonCheck.where({
        workspaceId,
        id: event.subjectId,
      }).first();

      if (!check) return [];

      await lockSubject(ctx, `person:${check.personId}`);

      return personCheckOps(ctx, check.personId);
    }

    case "policy.review_due":
    case "policy.published":
    case "policy.unpublished":
    case "policy.archived":
      await lockSubject(ctx, `policy:${event.subjectId}`);

      return [
        ...(await policyReviewOps(ctx, event.subjectId, POLICY_REVIEW_TRIGGERS[event.type])),
        ...(await policyDriftTaskOps(ctx, event)),
      ];
    case "policy.drift_detected":
    case "policy.drift_resolved":
    case "policy.declined":
      await lockSubject(ctx, `policy:${event.subjectId}`);

      return policyDriftTaskOps(ctx, event);
    case "vendor.review_due":
    case "vendor.updated":
    case "vendor.archived":
      await lockSubject(ctx, `vendor:${event.subjectId}`);

      return vendorReviewTaskOps(
        tx,
        workspaceId,
        ctx.now,
        event.subjectId,
        event.type === "vendor.review_due"
          ? "review_due"
          : event.type === "vendor.updated"
            ? "updated"
            : "archived",
      );
    case "vendor_document.expiring":
    case "vendor_document.expired":
    case "vendor_document.analyzed": {
      // A report's vendor never changes, so it is read before the vendor's lock.
      const document = await tx.orm.public.VendorDocument.where({
        workspaceId,
        id: event.subjectId,
      })
        .select("vendorId")
        .first();

      if (!document) return [];

      await lockSubject(ctx, `vendor:${document.vendorId}`);

      const { ops } = await reportTaskOps(tx, workspaceId, ctx.now, event.subjectId, event.type);

      if (event.type !== "vendor_document.analyzed") return ops;

      await lockSubject(ctx, `vendor_document:${event.subjectId}`);

      return [...ops, ...(await documentRequirementTaskOps(tx, workspaceId, event.subjectId))];
    }

    case "vendor_requirement.decided":
      return requirementOps(ctx, event.subjectId);

    case "browser_signin.lost":
    case "browser_signin.restored":
    case "browser_signin.removed": {
      await lockSubject(ctx, `browser_signin:${event.subjectId}`);

      return signinLostOps(tx, workspaceId, event.subjectId);
    }

    case "vendor.connection_lost":
    case "vendor.connected":
    case "vendor.disconnected": {
      const connectionId = connectionOfEvent(event);

      if (!connectionId) return [];

      await lockSubject(ctx, `connection:${connectionId}`);

      return reconnectTaskOps(tx, workspaceId, connectionId);
    }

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

  // Every applicable item that is not paused, as the clock would have planned it, then the open
  // tasks of the others, which close.
  const items = await tx.orm.public.Evidence.where({ workspaceId })
    .where((row) => row.notApplicableReason.isNull())
    .where((row) => row.automationPausedAt.isNull())
    .select("id")
    .all();

  const planned = new Set(items.map((item) => item.id));

  for (const item of items) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one item after another.
    ops.push(...(await evidenceDueOps(ctx, item.id, "reconcile")));
  }

  // The open items of the kind tasks (ADR 0059): what each rule opened and has not closed.
  const open = (await openItems(tx, workspaceId)).map((item) => ({
    subjectRef: item.ref,
    evidenceId: item.evidence_id,
  }));

  for (const task of open) {
    if (
      task.subjectRef.startsWith("evidence:") &&
      task.evidenceId &&
      !planned.has(task.evidenceId)
    ) {
      // oxlint-disable-next-line no-await-in-loop -- reads, one item after another.
      ops.push(...(await evidenceDueOps(ctx, task.evidenceId, "proof")));
    }
  }

  // Every risk: a live acceptance inside its notice, or lapsed, keeps its task.
  const risks = await tx.orm.public.Risk.where({ workspaceId }).select("id").all();

  for (const risk of risks) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one risk after another.
    ops.push(...(await acceptanceOps(ctx, risk.id, "reconcile")));
  }

  const policies = await tx.orm.public.Policy.where({ workspaceId }).select("id").all();

  for (const policy of policies) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one policy after another.
    ops.push(...(await policyReviewOps(ctx, policy.id, "review_due")));
  }

  ops.push(...(await policyDriftReconcileOps(ctx)));

  const vendors = await tx.orm.public.Vendor.where({ workspaceId }).select("id").all();

  for (const vendor of vendors) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one vendor after another.
    ops.push(...(await vendorReviewTaskOps(tx, workspaceId, ctx.now, vendor.id, "review_due")));
  }

  // Connections that need a reconnect, and the open Reconnect tasks of the others, which close.
  const lost = await tx.orm.public.Connection.where({ workspaceId, status: "needs_reconnect" })
    .select("id")
    .all();

  const reconnects = new Set(lost.map((connection) => connection.id));

  for (const task of open) {
    const connectionId = task.subjectRef.startsWith("connection:")
      ? task.subjectRef.slice("connection:".length)
      : null;

    if (connectionId) reconnects.add(connectionId);
  }

  for (const connectionId of reconnects) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one connection after another.
    ops.push(...(await reconnectTaskOps(tx, workspaceId, connectionId)));
  }

  // Open customer requirements, and the open tasks of decided or removed ones, which close.
  const requirements = await tx.orm.public.VendorRequirement.where({ workspaceId, status: "open" })
    .select("id")
    .all();

  const asked = new Set(requirements.map((requirement) => requirement.id));

  for (const task of open) {
    const requirementId = task.subjectRef.startsWith("vendor_requirement:")
      ? task.subjectRef.slice("vendor_requirement:".length)
      : null;

    if (requirementId) asked.add(requirementId);
  }

  for (const requirementId of asked) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one requirement after another.
    ops.push(...(await requirementTaskOps(tx, workspaceId, requirementId)));
  }

  ops.push(...(await deviceReconcileOps(tx, workspaceId, ctx.now)));

  // Sign-ins that need a sign-in, and the open tasks of the others, which close.
  const lostSignins = await tx.orm.public.BrowserSignin.where({
    workspaceId,
    status: "needs_login",
  })
    .select("id")
    .all();

  const signins = new Set(lostSignins.map((signin) => signin.id));

  for (const task of open) {
    const signinId = task.subjectRef.startsWith("browser_signin:")
      ? task.subjectRef.slice("browser_signin:".length)
      : null;

    if (signinId) signins.add(signinId);
  }

  for (const signinId of signins) {
    // oxlint-disable-next-line no-await-in-loop -- reads, one sign-in after another.
    ops.push(...(await signinLostOps(tx, workspaceId, signinId)));
  }

  return ops;
}

/** The task of a browser sign-in that needs a sign-in (ADR 0058). */
async function signinLostOps(
  tx: DbTx,
  workspaceId: string,
  signinId: string,
): Promise<readonly TaskOp[]> {
  const signin = await tx.orm.public.BrowserSignin.where({ workspaceId, id: signinId })
    .select("label", "status", "ownerUserId", "lostAt")
    .first();

  return planSigninLost({
    signinId,
    signin: signin
      ? {
          label: signin.label,
          status:
            signin.status === "needs_login" || signin.status === "paused"
              ? signin.status
              : "active",
          ownerUserId: signin.ownerUserId,
          lostAt: signin.lostAt,
        }
      : null,
    workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
  });
}

export const tasks: Listener = {
  id: "tasks",
  // 7: one task per kind of work, its records as items (ADR 0059).
  version: 8,
  events: TASK_EVENTS,
  emits: ["task.created", "task.completed", "task.items_changed"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step("tasks", async () => {
      await sharedAdvisoryLock(ctx.tx, workspaceLock(ctx.workspaceId));

      // Every event is planned first, under its subjects' locks, and the operations are written
      // once after: the writer then locks kind rows (ADR 0059) after every subject lock, so two
      // deliveries never wait on each other's kind row and subject in turn.
      const ops: TaskOp[] = [];

      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- one event after another, in order.
        ops.push(...(await opsOf(ctx, event)));
      }

      await ctx.writers.tasks.apply(ctx, ops);
    }),
  reconcile: (_workspaceId, ctx) =>
    step("tasks", async () => {
      await advisoryLock(ctx.tx, workspaceLock(ctx.workspaceId));
      // The per-record tasks from before ADR 0059 give way to their kind tasks' items.
      await retireOldTasks(ctx.tx, ctx);
      await ctx.writers.tasks.apply(ctx, await reconcileOps(ctx));
    }),
};
