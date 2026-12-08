import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { unique } from "./run.ts";

/** What `control-state` reads to resolve the controls an event touches. */

/**
 * The controls a framework's requirements link, removed links too: a control whose link was
 * removed may have left scope, so it is recomputed with the others (ADR 0067).
 */
export const frameworkControls = (tx: DbTx, workspaceId: string, frameworkId: string) =>
  storeCall("hub.controlState.frameworkControls", async () => {
    const requirements = await tx.orm.public.Requirement.where({ workspaceId, frameworkId })
      .select("id")
      .all();

    if (requirements.length === 0) return [];

    const links = await tx.orm.public.RequirementControl.where({ workspaceId })
      .where((row) => row.requirementId.in(requirements.map((requirement) => requirement.id)))
      .select("controlId")
      .all();

    return unique(links.map((link) => link.controlId));
  });

/** A signal's SCF control; null when the signal is gone. */
export const signalScfControl = (tx: DbTx, workspaceId: string, signalId: string) =>
  storeCall("hub.controlState.signalScfControl", async () => {
    const signal = await tx.orm.public.ControlSignal.where({ workspaceId, id: signalId }).first();

    return signal ? signal.scfControlId : null;
  });

/** Every evidence item of a workspace, for reconcile. */
export const workspaceEvidence = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.controlState.workspaceEvidence", async () => {
    const rows = await tx.orm.public.Evidence.where({ workspaceId }).select("id").all();

    return rows.map((row) => row.id);
  });
