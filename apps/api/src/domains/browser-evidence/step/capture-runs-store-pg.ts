import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { CaptureRunsStoreService } from "./capture-runs-store.ts";

/** The Postgres adapter of `CaptureRunsStore` (ADR 0058, ADR 0062). */
export function pgCaptureRunsStore(pool: Pool): CaptureRunsStoreService {
  return {
    // The waiting steps of a sign-in, made due now, in one statement.
    wakeSteps: (workspaceId, signinId) =>
      storeCall("captureRuns.wakeSteps", async () => {
        const { rows } = await pool.query<{ run_id: string }>(
          `UPDATE workflow_step_run
              SET resume_at = now()
            WHERE workspace_id = $1
              AND status = 'waiting'
              AND resume_state ->> 'signinId' = $2
           RETURNING run_id`,
          [workspaceId, signinId],
        );

        return rows.map((row) => row.run_id);
      }),
    // One waiting step, made due now.
    wakeStep: (runId, nodeKey) =>
      storeCall("captureRuns.wakeStep", async () => {
        const { rowCount } = await pool.query(
          `UPDATE workflow_step_run SET resume_at = now()
            WHERE run_id = $1 AND node_key = $2 AND status = 'waiting'`,
          [runId, nodeKey],
        );

        return (rowCount ?? 0) > 0;
      }),
  };
}
