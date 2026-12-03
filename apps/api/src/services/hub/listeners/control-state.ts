import type { HubEvent } from "@comp/core/events";
import type { DbTx } from "../../txid.ts";
import type { Listener } from "../listener.ts";
import { controlsOfRisks, controlsOfScf, workspaceControls } from "../writers/control-state.ts";
import { step, unique } from "./run.ts";

/**
 * `control-state` (spec 7.0, 8.4): recomputes the derived columns of the controls an event
 * touches, under row locks, and emits `control.state_changed` when a state changes. It resolves
 * the controls from current rows: never trusting that a payload is still true.
 */

async function frameworkControls(tx: DbTx, workspaceId: string, frameworkId: string) {
  const requirements = await tx.orm.public.Requirement.where({ workspaceId, frameworkId })
    .select("id")
    .all();

  if (requirements.length === 0) return [];

  const links = await tx.orm.public.RequirementControl.where({ workspaceId })
    .where((row) => row.requirementId.in(requirements.map((requirement) => requirement.id)))
    .select("controlId")
    .all();

  return unique(links.map((link) => link.controlId));
}

/** The controls and evidence items one event touches. */
async function targetOf(tx: DbTx, event: HubEvent) {
  const { workspaceId } = event;

  switch (event.type) {
    case "evidence_proof.added":
    case "evidence_proof.revoked":
      return { controlIds: [], evidenceIds: [event.payload.evidenceId] };
    case "evidence.due":
      return { controlIds: [], evidenceIds: [event.subjectId] };
    case "control_signal.changed":
    case "control_signal.overdue": {
      const signal = await tx.orm.public.ControlSignal.where({
        workspaceId,
        id: event.subjectId,
      }).first();

      return {
        controlIds: signal ? await controlsOfScf(tx, workspaceId, [signal.scfControlId]) : [],
      };
    }

    case "risk.accepted":
    case "risk_acceptance.expired":
      return { controlIds: await controlsOfRisks(tx, workspaceId, [event.payload.riskId]) };
    case "control.updated":
      return { controlIds: [event.subjectId] };
    case "framework.adopted":
    case "framework.archived":
      return { controlIds: await frameworkControls(tx, workspaceId, event.subjectId) };
    default:
      return { controlIds: [] };
  }
}

export const controlState: Listener = {
  id: "control-state",
  version: 1,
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
  ],
  emits: ["control.state_changed"],
  daily: true,
  apply: (events, _prepared, ctx) =>
    step("control-state", async () => {
      const controlIds: string[] = [];
      const evidenceIds: string[] = [];

      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- reads, one event after another.
        const target = await targetOf(ctx.tx, event);

        controlIds.push(...target.controlIds);
        evidenceIds.push(...(target.evidenceIds ?? []));
      }

      await ctx.writers.controlState.recompute(ctx, {
        controlIds: unique(controlIds),
        evidenceIds: unique(evidenceIds),
      });
    }),
  reconcile: (workspaceId, ctx) =>
    step("control-state", async () => {
      const evidence = await ctx.tx.orm.public.Evidence.where({ workspaceId }).select("id").all();

      await ctx.writers.controlState.recompute(ctx, {
        controlIds: await workspaceControls(ctx.tx, workspaceId),
        evidenceIds: evidence.map((row) => row.id),
      });
    }),
};
