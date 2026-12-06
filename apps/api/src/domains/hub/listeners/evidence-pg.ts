import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";

/** Every signal of a workspace, in id order, for the `evidence` reconcile. */
export const workspaceSignals = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.evidence.workspaceSignals", async () => {
    const rows = await tx.orm.public.ControlSignal.where({ workspaceId })
      .select("id")
      .orderBy((row) => row.id.asc())
      .all();

    return rows.map((row) => row.id);
  });
