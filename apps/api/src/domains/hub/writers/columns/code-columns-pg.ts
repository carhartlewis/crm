import { Effect } from "effect";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";

/**
 * A custom control's new code (ADR 0067): signals and source links key on the control's code,
 * so they move with it. The structure service calls it as a library in its transaction, before
 * it recomputes the control.
 */
export const renameControlCode = (tx: DbTx, workspaceId: string, from: string, to: string) =>
  storeCall("hub.renameControlCode", async () => {
    await tx.execute(
      tx.raw.sql`UPDATE control_signal SET scf_control_id = ${to}
        WHERE workspace_id = ${workspaceId} AND scf_control_id = ${from}`
        .affectedCount()
        .build(),
    );

    await tx.execute(
      tx.raw.sql`UPDATE source_control_link SET scf_control_id = ${to}
        WHERE workspace_id = ${workspaceId} AND scf_control_id = ${from}`
        .affectedCount()
        .build(),
    );
  }).pipe(Effect.asVoid);
