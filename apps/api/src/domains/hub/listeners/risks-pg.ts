import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";

/** What the `risks` listener reads. */

const TEXT = "pg/text@1";

/** A signal by id; null when it is gone. */
export const readSignal = (tx: DbTx, workspaceId: string, id: string) =>
  storeCall("hub.risks.readSignal", () =>
    tx.orm.public.ControlSignal.where({ workspaceId, id }).first(),
  );

/** A workspace control by its SCF id; null when the workspace has none. */
export const controlOfScf = (tx: DbTx, workspaceId: string, scfId: string) =>
  storeCall("hub.risks.controlOfScf", () =>
    tx.orm.public.Control.where({ workspaceId, scfId }).first(),
  );

/** A workspace control by id; null when it is gone. */
export const readControl = (tx: DbTx, workspaceId: string, id: string) =>
  storeCall("hub.risks.readControl", () =>
    tx.orm.public.Control.where({ workspaceId, id }).first(),
  );

/**
 * The control's first SCF risk that the catalog marks likely; null for a custom control, which has
 * no release (ADR 0067).
 */
export const likelyRisk = (tx: DbTx, releaseId: string | null, scfId: string) =>
  storeCall("hub.risks.likelyRisk", async () => {
    if (releaseId === null) return null;

    const rows = await tx.query(
      tx.raw.sql`SELECT risk_id FROM scf_control_risk
        WHERE release_id = ${releaseId} AND control_id = ${scfId} AND likelihood = 'likely'
        ORDER BY risk_id LIMIT 1`
        .returnsRow({ risk_id: TEXT })
        .build(),
    );

    return [...rows][0]?.risk_id ?? null;
  });
