import { driftChecks, planDriftEvents } from "@comp/compliance/policy-facts";
import { Effect } from "effect";
import type { Listener, ListenerCtx } from "../listener.ts";
import { advisoryLock } from "../writers/columns/locks-pg.ts";
import { writePolicyDrift } from "../writers/columns/score-columns-pg.ts";
import { emitEvent } from "../writers/emit-pg.ts";
import { observedTools, publishedPolicyFacts, storedDrifts } from "./policy-drift-pg.ts";
import { step } from "./run.ts";

/**
 * `policy-drift` (spec 8.4, 9.4): compares the facts of every published policy with the tools the
 * workspace is seen to use, after any vendor change and when a policy is published, unpublished or
 * archived.
 * No `prepare` and no agent, so drift is found while the agent is off. Each drift's state is a
 * `policy_drift` row, which only this listener writes: it emits `policy.drift_detected` when a
 * fact starts to drift or drifts from another set of tools
 * (`drift:<policyId>:<fact>:<observedHash>:<detection>`), and `policy.drift_resolved` when an open
 * drift matches again or its policy no longer names the fact. `tasks` opens the drift task;
 * `policy-draft` starts the draft.
 */

/** Checks every published policy against the tools in use and records the drift events. */
export const detectDrift = Effect.fn("PolicyDrift.detect")(function* (ctx: ListenerCtx) {
  const { tx, workspaceId } = ctx;

  // One check of a workspace at a time: a delivery and a reconcile could otherwise both decide
  // from the same rows.
  yield* advisoryLock(tx, `${workspaceId}:policy-drift`);

  const policies = yield* publishedPolicyFacts(tx, workspaceId);
  const states = yield* storedDrifts(tx, workspaceId);

  if (policies.length === 0 && !states.some((state) => state.open)) return;

  const checks = driftChecks(policies, yield* observedTools(tx, workspaceId));

  // Recorded in order.
  for (const event of planDriftEvents(checks, states)) {
    yield* writePolicyDrift(tx, workspaceId, event.state, ctx.now);
    ctx.tally("drifts");
    yield* emitEvent(ctx, {
      type: event.type,
      subjectId: event.policyId,
      payload: { fact: event.fact },
      dedupeKey: event.dedupeKey,
    });
  }
});

export const policyDrift: Listener = {
  id: "policy-drift",
  // 2: the drift's state lives in `policy_drift`, and each detection's key counts detections.
  version: 3,
  events: [
    "vendor.connected",
    "vendor.disconnected",
    "vendor.created",
    "vendor.updated",
    "vendor.archived",
    "policy.published",
    "policy.unpublished",
    "policy.archived",
  ],
  emits: ["policy.drift_detected", "policy.drift_resolved"],
  // Every vendor change and every published, unpublished or archived policy of a workspace is one
  // check of its policies, in order.
  subject: (event) => event.workspaceId,
  apply: (_events, _prepared, ctx) => step("policy-drift", detectDrift(ctx)),
  reconcile: (_workspaceId, ctx) => step("policy-drift", detectDrift(ctx)),
};
