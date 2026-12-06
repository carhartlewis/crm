import { type PolicyReviewFacts, planOwnerChange, type TaskOp } from "@comp/compliance/tasks";
import type { HubEvent } from "@comp/core/events";
import { Effect } from "effect";
import type { StoreError } from "../../../../platform/failures.ts";
import { deviceTaskOps } from "../../../devices/tasks-pg.ts";
import { connectionOfEvent } from "../../../vendors/vendor-findings-tasks.ts";
import type { ListenerCtx } from "../../listener.ts";
import { advisoryLock } from "../../writers/columns/locks-pg.ts";
import { policyDriftTaskOps } from "./policy-drift-tasks.ts";
import {
  acceptanceOps,
  evidenceDueOps,
  failSignalOps,
  personCheckOps,
  policyReviewOps,
  signinLostOps,
} from "./task-rules.ts";
import {
  checkPerson,
  controlOwner,
  documentRequirementOps,
  documentVendor,
  reconnectOps,
  reportOps,
  requirementDocument,
  requirementOps,
  signalSource,
  vendorReviewOps,
} from "./task-rows-pg.ts";

/**
 * Spec 8.3: a writer locks what it recomputes before it reads. Each delivery holds the
 * workspace's tasks lock shared and the subject's lock alone, then reads the facts and applies
 * them in the same transaction. So two deliveries for one subject (two signals of one source, a
 * person and their check) plan one after the other, each from facts the other committed.
 * Reconcile holds the workspace's lock alone: no delivery runs beside it.
 */
export const workspaceLock = (workspaceId: string) => `${workspaceId}:tasks`;

export const lockSubject = (ctx: ListenerCtx, subject: string) =>
  advisoryLock(ctx.tx, `${ctx.workspaceId}:tasks:${subject}`);

type Ops = Effect.fn.Return<readonly TaskOp[], StoreError>;

/** The Customer requirement rule for one requirement, under its report's lock. */
const requirementOpsLocked = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  requirementId: string,
): Ops {
  const { tx, workspaceId } = ctx;

  // A requirement's report never changes, so it is read before the report's lock.
  const documentId = yield* requirementDocument(tx, workspaceId, requirementId);

  yield* lockSubject(
    ctx,
    documentId ? `vendor_document:${documentId}` : `vendor_requirement:${requirementId}`,
  );

  return yield* requirementOps(tx, workspaceId, requirementId);
});

const deviceCtx = (ctx: ListenerCtx) => ({
  tx: ctx.tx,
  workspaceId: ctx.workspaceId,
  now: ctx.now,
  lock: (subject: string) => lockSubject(ctx, subject),
});

/** The policy event each review plan answers. */
const POLICY_REVIEW_TRIGGERS = {
  "policy.review_due": "review_due",
  "policy.published": "published",
  "policy.unpublished": "unpublished",
  "policy.archived": "archived",
} as const satisfies Record<string, PolicyReviewFacts["trigger"]>;

/** The rules of a policy event: its review, then its drift. */
const policyOps = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  event: HubEvent<keyof typeof POLICY_REVIEW_TRIGGERS>,
): Ops {
  const review = yield* policyReviewOps(ctx, event.subjectId, POLICY_REVIEW_TRIGGERS[event.type]);

  return [...review, ...(yield* policyDriftTaskOps(ctx, event))];
});

/** The rules of a report event, through its vendor and then the report itself. */
const reportEventOps = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  event: HubEvent<
    "vendor_document.expiring" | "vendor_document.expired" | "vendor_document.analyzed"
  >,
): Ops {
  const { tx, workspaceId } = ctx;

  // A report's vendor never changes, so it is read before the vendor's lock.
  const vendorId = yield* documentVendor(tx, workspaceId, event.subjectId);

  if (!vendorId) return [];

  yield* lockSubject(ctx, `vendor:${vendorId}`);

  const ops = yield* reportOps(tx, workspaceId, ctx.now, event.subjectId, event.type);

  if (event.type !== "vendor_document.analyzed") return ops;

  yield* lockSubject(ctx, `vendor_document:${event.subjectId}`);

  return [...ops, ...(yield* documentRequirementOps(tx, workspaceId, event.subjectId))];
});

/** The task operations of one event, over every rule that lists its type. */
export const opsOf = Effect.fnUntraced(function* (ctx: ListenerCtx, event: HubEvent): Ops {
  const { tx, workspaceId } = ctx;

  switch (event.type) {
    case "control_signal.changed": {
      // A signal's source never changes, so it is read before the source's lock.
      const source = yield* signalSource(tx, workspaceId, event.subjectId);

      if (!source) return [];

      // A requirement's signal follows its links: its Customer requirement task goes to the
      // owner of the linked control, which Jev may link after the report's read.
      if (source.kind === "vendor_requirement") return yield* requirementOpsLocked(ctx, source.id);

      yield* lockSubject(ctx, `signal:${source.kind}:${source.id}`);

      return yield* failSignalOps(ctx, source.kind, source.id);
    }

    case "control_link.changed":
      return event.payload.sourceKind === "vendor_requirement"
        ? yield* requirementOpsLocked(ctx, event.subjectId)
        : [];

    case "evidence.due":
      yield* lockSubject(ctx, `evidence:${event.subjectId}`);

      return yield* evidenceDueOps(ctx, event.subjectId, "due");
    case "evidence_proof.added":
      yield* lockSubject(ctx, `evidence:${event.payload.evidenceId}`);

      return yield* evidenceDueOps(ctx, event.payload.evidenceId, "proof");
    case "risk_acceptance.expiring":
      yield* lockSubject(ctx, `risk:${event.payload.riskId}`);

      return yield* acceptanceOps(ctx, event.payload.riskId, "expiring");
    case "risk.accepted":
      yield* lockSubject(ctx, `risk:${event.payload.riskId}`);

      return yield* acceptanceOps(ctx, event.payload.riskId, "accepted");
    case "risk.closed":
      yield* lockSubject(ctx, `risk:${event.subjectId}`);

      return yield* acceptanceOps(ctx, event.subjectId, "closed");
    case "control.updated": {
      if (event.payload.change !== "owner") return [];

      const control = yield* controlOwner(tx, workspaceId, event.subjectId);

      return control ? planOwnerChange(control.id, control.ownerUserId) : [];
    }

    case "person.added":
      yield* lockSubject(ctx, `person:${event.subjectId}`);

      return yield* personCheckOps(ctx, event.subjectId);
    case "person.updated": {
      yield* lockSubject(ctx, `person:${event.subjectId}`);

      const checks = yield* personCheckOps(ctx, event.subjectId);

      return [...checks, ...(yield* deviceTaskOps(deviceCtx(ctx), event))];
    }

    case "device.checked":
    case "device.removed":
    case "device.stale":
      return yield* deviceTaskOps(deviceCtx(ctx), event);
    case "person_check.decided":
    case "person_check.expired": {
      // A check's person never changes, so it is read before the person's lock.
      const personId = yield* checkPerson(tx, workspaceId, event.subjectId);

      if (!personId) return [];

      yield* lockSubject(ctx, `person:${personId}`);

      return yield* personCheckOps(ctx, personId);
    }

    case "policy.review_due":
    case "policy.published":
    case "policy.unpublished":
    case "policy.archived":
      yield* lockSubject(ctx, `policy:${event.subjectId}`);

      return yield* policyOps(ctx, event);
    case "policy.drift_detected":
    case "policy.drift_resolved":
    case "policy.declined":
      yield* lockSubject(ctx, `policy:${event.subjectId}`);

      return yield* policyDriftTaskOps(ctx, event);
    case "vendor.review_due":
    case "vendor.updated":
    case "vendor.archived":
      yield* lockSubject(ctx, `vendor:${event.subjectId}`);

      return yield* vendorReviewOps(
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
    case "vendor_document.analyzed":
      return yield* reportEventOps(ctx, event);

    case "vendor_requirement.decided":
      return yield* requirementOpsLocked(ctx, event.subjectId);

    case "browser_signin.lost":
    case "browser_signin.restored":
    case "browser_signin.removed":
      yield* lockSubject(ctx, `browser_signin:${event.subjectId}`);

      return yield* signinLostOps(ctx, event.subjectId);

    case "vendor.connection_lost":
    case "vendor.connected":
    case "vendor.disconnected": {
      const connectionId = connectionOfEvent(event);

      if (!connectionId) return [];

      yield* lockSubject(ctx, `connection:${connectionId}`);

      return yield* reconnectOps(tx, workspaceId, connectionId);
    }

    default:
      return [];
  }
});
