import type { HubEvent } from "@comp/core/events";
import type { DbTx } from "../../txid.ts";
import type { Listener, ListenerCtx } from "../listener.ts";
import { isHubRiskSource } from "../writers/risks.ts";
import { step } from "./run.ts";

/**
 * `risks` (spec 8.4): a high or critical fail past its fix-by date gets a risk of its source, and
 * a control that starts failing gets a `control_gap` risk, both through `RiskWriter`: treatment
 * undecided, owned by the control owner, linked to the control, with the control's first likely
 * SCF risk.
 */

const TEXT = "pg/text@1";

/** The control's first SCF risk that the catalog marks likely. */
async function likelyRisk(tx: DbTx, releaseId: string, scfId: string) {
  const rows = await tx.query(
    tx.raw.sql`SELECT risk_id FROM scf_control_risk
      WHERE release_id = ${releaseId} AND control_id = ${scfId} AND likelihood = 'likely'
      ORDER BY risk_id LIMIT 1`
      .returnsRow({ risk_id: TEXT })
      .build(),
  );

  return [...rows][0]?.risk_id ?? null;
}

async function riskOfSignal(ctx: ListenerCtx, event: HubEvent) {
  const { tx, workspaceId, now } = ctx;

  const signal = await tx.orm.public.ControlSignal.where({
    workspaceId,
    id: event.subjectId,
  }).first();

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

  const control = await tx.orm.public.Control.where({
    workspaceId,
    scfId: signal.scfControlId,
  }).first();

  await ctx.writers.risks.ensureForSource(ctx, {
    sourceKind: signal.sourceKind,
    sourceId: signal.sourceId,
    title: signal.proofSummary ?? `A ${signal.severity} finding on ${signal.scfControlId}`,
    description: null,
    scfRiskId: control ? await likelyRisk(tx, control.releaseId, control.scfId) : null,
    category: null,
    ownerUserId: control?.ownerUserId ?? null,
    controlIds: control ? [control.id] : [],
  });
}

async function riskOfControl(ctx: ListenerCtx, event: HubEvent<"control.state_changed">) {
  if (event.payload.to !== "failing") return;

  const { tx, workspaceId } = ctx;
  const control = await tx.orm.public.Control.where({ workspaceId, id: event.subjectId }).first();

  if (!control || control.state !== "failing") return;

  await ctx.writers.risks.ensureForSource(ctx, {
    sourceKind: "control_gap",
    sourceId: control.id,
    title: `${control.scfId} ${control.name} is failing`,
    description: null,
    scfRiskId: await likelyRisk(tx, control.releaseId, control.scfId),
    category: null,
    ownerUserId: control.ownerUserId,
    controlIds: [control.id],
  });
}

export const risks: Listener = {
  id: "risks",
  version: 1,
  events: ["control_signal.changed", "control_signal.overdue", "control.state_changed"],
  emits: ["risk.created", "risk.updated"],
  apply: (events, _prepared, ctx) =>
    step("risks", async () => {
      for (const event of events) {
        if (event.type === "control.state_changed") {
          // oxlint-disable-next-line no-await-in-loop -- one event after another.
          await riskOfControl(ctx, event);
        } else {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await riskOfSignal(ctx, event);
        }
      }
    }),
};
