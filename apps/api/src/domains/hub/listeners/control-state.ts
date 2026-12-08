import type { HubEvent } from "@comp/core/events";
import { Effect } from "effect";
import type { DbTx } from "../../../platform/txid.ts";
import type { Listener } from "../listener.ts";
import { controlsOfRisks, controlsOfScf, workspaceControls } from "../writers/control-state-pg.ts";
import { frameworkControls, signalScfControl, workspaceEvidence } from "./control-state-pg.ts";
import { step, unique } from "./run.ts";

/**
 * `control-state` (spec 7.0, 8.4): recomputes the derived columns of the controls an event
 * touches, under row locks, and emits `control.state_changed` when a state changes. It resolves
 * the controls from current rows: never trusting that a payload is still true.
 */

interface Target {
  readonly controlIds: readonly string[];
  readonly evidenceIds?: readonly string[];
}

/** The controls and evidence items one event touches. */
const targetOf = Effect.fnUntraced(function* (tx: DbTx, event: HubEvent) {
  const { workspaceId } = event;

  switch (event.type) {
    case "evidence_proof.added":
    case "evidence_proof.revoked":
      return { controlIds: [], evidenceIds: [event.payload.evidenceId] } satisfies Target;
    case "evidence.due":
      return { controlIds: [], evidenceIds: [event.subjectId] } satisfies Target;
    case "control_signal.changed":
    case "control_signal.overdue": {
      const scfId = yield* signalScfControl(tx, workspaceId, event.subjectId);

      return {
        controlIds: scfId === null ? [] : yield* controlsOfScf(tx, workspaceId, [scfId]),
      } satisfies Target;
    }

    case "risk.accepted":
    case "risk_acceptance.expired":
      return {
        controlIds: yield* controlsOfRisks(tx, workspaceId, [event.payload.riskId]),
      } satisfies Target;
    case "control.updated":
      return { controlIds: [event.subjectId] } satisfies Target;
    case "framework.adopted":
    case "framework.archived":
    case "framework.changed":
      return {
        controlIds: yield* frameworkControls(tx, workspaceId, event.subjectId),
      } satisfies Target;
    default:
      return { controlIds: [] } satisfies Target;
  }
});

export const controlState: Listener = {
  id: "control-state",
  version: 2,
  events: [
    "evidence_proof.added",
    "evidence_proof.revoked",
    "evidence.due",
    "control_signal.changed",
    "control_signal.overdue",
    "risk.accepted",
    "risk_acceptance.expired",
    "control.updated",
    "framework.adopted",
    "framework.archived",
    "framework.changed",
  ],
  emits: ["control.state_changed"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step(
      "control-state",
      Effect.gen(function* () {
        const controlIds: string[] = [];
        const evidenceIds: string[] = [];

        // Reads, one event after another.
        for (const event of events) {
          const target: Target = yield* targetOf(ctx.tx, event);

          controlIds.push(...target.controlIds);
          evidenceIds.push(...(target.evidenceIds ?? []));
        }

        yield* ctx.writers.controlState.recompute(ctx, {
          controlIds: unique(controlIds),
          evidenceIds: unique(evidenceIds),
        });
      }),
    ),
  reconcile: (workspaceId, ctx) =>
    step(
      "control-state",
      Effect.gen(function* () {
        const evidenceIds = yield* workspaceEvidence(ctx.tx, workspaceId);

        yield* ctx.writers.controlState.recompute(ctx, {
          controlIds: yield* workspaceControls(ctx.tx, workspaceId),
          evidenceIds,
        });
      }),
    ),
};
