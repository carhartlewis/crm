import type { TaskOp } from "@comp/compliance/tasks";
import { Effect } from "effect";
import type { StoreError } from "../../../../platform/failures.ts";
import { deviceReconcileOps } from "../../../devices/tasks-pg.ts";
import type { ListenerCtx } from "../../listener.ts";
import { openItems } from "../../writers/tasks-pg.ts";
import { policyDriftReconcileOps } from "./policy-drift-tasks.ts";
import {
  acceptanceOps,
  evidenceDueOps,
  failSignalOps,
  personCheckOps,
  policyReviewOps,
  signinLostOps,
} from "./task-rules.ts";
import {
  lostConnections,
  lostSignins,
  openRequirements,
  plannedEvidence,
  reconnectOps,
  requirementOps,
  signalSources,
  vendorReviewOps,
  workspacePeople,
  workspacePolicies,
  workspaceRisks,
  workspaceVendors,
} from "./task-rows-pg.ts";

/** The ids after `prefix` of the open items whose ref starts with it, when there is one. */
const refsAfter = (open: readonly { readonly subjectRef: string }[], prefix: string) =>
  open.flatMap((task) => {
    const id = task.subjectRef.startsWith(prefix) ? task.subjectRef.slice(prefix.length) : "";

    return id ? [id] : [];
  });

/**
 * Every rule over current rows, for reconcile: opens what is due, closes what is done. Reads, one
 * subject after another.
 */
export const reconcileOps = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
): Effect.fn.Return<readonly TaskOp[], StoreError> {
  const { tx, workspaceId } = ctx;
  const ops: TaskOp[] = [];

  for (const personId of yield* workspacePeople(tx, workspaceId)) {
    ops.push(...(yield* personCheckOps(ctx, personId)));
  }

  for (const source of yield* signalSources(tx, workspaceId)) {
    ops.push(...(yield* failSignalOps(ctx, source.kind, source.id)));
  }

  // Every applicable item that is not paused, as the clock would have planned it, then the open
  // tasks of the others, which close.
  const items = yield* plannedEvidence(tx, workspaceId);
  const planned = new Set(items);

  for (const itemId of items) {
    ops.push(...(yield* evidenceDueOps(ctx, itemId, "reconcile")));
  }

  // The open items of the kind tasks (ADR 0059): what each rule opened and has not closed.
  const open = (yield* openItems(tx, workspaceId)).map((item) => ({
    subjectRef: item.ref,
    evidenceId: item.evidence_id,
  }));

  for (const task of open) {
    if (
      task.subjectRef.startsWith("evidence:") &&
      task.evidenceId &&
      !planned.has(task.evidenceId)
    ) {
      ops.push(...(yield* evidenceDueOps(ctx, task.evidenceId, "proof")));
    }
  }

  // Every risk: a live acceptance inside its notice, or lapsed, keeps its task.
  for (const riskId of yield* workspaceRisks(tx, workspaceId)) {
    ops.push(...(yield* acceptanceOps(ctx, riskId, "reconcile")));
  }

  for (const policyId of yield* workspacePolicies(tx, workspaceId)) {
    ops.push(...(yield* policyReviewOps(ctx, policyId, "review_due")));
  }

  ops.push(...(yield* policyDriftReconcileOps(ctx)));

  for (const vendorId of yield* workspaceVendors(tx, workspaceId)) {
    ops.push(...(yield* vendorReviewOps(tx, workspaceId, ctx.now, vendorId, "review_due")));
  }

  // Connections that need a reconnect, and the open Reconnect tasks of the others, which close.
  const reconnects = new Set(yield* lostConnections(tx, workspaceId));

  for (const connectionId of refsAfter(open, "connection:")) reconnects.add(connectionId);

  for (const connectionId of reconnects) {
    ops.push(...(yield* reconnectOps(tx, workspaceId, connectionId)));
  }

  // Open customer requirements, and the open tasks of decided or removed ones, which close.
  const asked = new Set(yield* openRequirements(tx, workspaceId));

  for (const requirementId of refsAfter(open, "vendor_requirement:")) asked.add(requirementId);

  for (const requirementId of asked) {
    ops.push(...(yield* requirementOps(tx, workspaceId, requirementId)));
  }

  ops.push(...(yield* deviceReconcileOps(tx, workspaceId, ctx.now)));

  // Sign-ins that need a sign-in, and the open tasks of the others, which close.
  const signins = new Set(yield* lostSignins(tx, workspaceId));

  for (const signinId of refsAfter(open, "browser_signin:")) signins.add(signinId);

  for (const signinId of signins) {
    ops.push(...(yield* signinLostOps(ctx, signinId)));
  }

  return ops;
});
