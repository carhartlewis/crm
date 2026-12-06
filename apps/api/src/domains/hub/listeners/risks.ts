import type { HubEvent } from "@comp/core/events";
import { Effect } from "effect";
import type { Listener, ListenerCtx } from "../listener.ts";
import { isHubRiskSource } from "../writers/risks-pg.ts";
import { controlOfScf, likelyRisk, readControl, readSignal } from "./risks-pg.ts";
import { step } from "./run.ts";

/**
 * `risks` (spec 8.4): a high or critical fail past its fix-by date gets a risk of its source, and
 * a control that starts failing gets a `control_gap` risk, both through `RiskWriter`: treatment
 * undecided, owned by the control owner, linked to the control, with the control's first likely
 * SCF risk.
 */

const riskOfSignal = Effect.fnUntraced(function* (ctx: ListenerCtx, event: HubEvent) {
  const { tx, workspaceId, now } = ctx;
  const signal = yield* readSignal(tx, workspaceId, event.subjectId);

  if (
    !signal ||
    signal.outcome !== "fail" ||
    (signal.severity !== "high" && signal.severity !== "critical") ||
    signal.fixBy === null ||
    signal.fixBy > now ||
    !isHubRiskSource(signal.sourceKind)
  ) {
    return;
  }

  const control = yield* controlOfScf(tx, workspaceId, signal.scfControlId);

  yield* ctx.writers.risks.ensureForSource(ctx, {
    sourceKind: signal.sourceKind,
    sourceId: signal.sourceId,
    title: signal.proofSummary ?? `A ${signal.severity} finding on ${signal.scfControlId}`,
    description: null,
    scfRiskId: control ? yield* likelyRisk(tx, control.releaseId, control.scfId) : null,
    category: null,
    ownerUserId: control?.ownerUserId ?? null,
    controlIds: control ? [control.id] : [],
  });
});

const riskOfControl = Effect.fnUntraced(function* (
  ctx: ListenerCtx,
  event: HubEvent<"control.state_changed">,
) {
  if (event.payload.to !== "failing") return;

  const { tx, workspaceId } = ctx;
  const control = yield* readControl(tx, workspaceId, event.subjectId);

  if (!control || control.state !== "failing") return;

  yield* ctx.writers.risks.ensureForSource(ctx, {
    sourceKind: "control_gap",
    sourceId: control.id,
    title: `${control.scfId} ${control.name} is failing`,
    description: null,
    scfRiskId: yield* likelyRisk(tx, control.releaseId, control.scfId),
    category: null,
    ownerUserId: control.ownerUserId,
    controlIds: [control.id],
  });
});

export const risks: Listener = {
  id: "risks",
  version: 1,
  events: ["control_signal.changed", "control_signal.overdue", "control.state_changed"],
  emits: ["risk.created", "risk.updated"],
  apply: (events, _prepared, ctx) =>
    step(
      "risks",
      Effect.gen(function* () {
        // One event after another.
        for (const event of events) {
          if (event.type === "control.state_changed") yield* riskOfControl(ctx, event);
          else yield* riskOfSignal(ctx, event);
        }
      }),
    ),
};
