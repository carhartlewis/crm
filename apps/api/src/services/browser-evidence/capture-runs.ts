import { Context, Effect, Layer } from "effect";
import type { Pool } from "pg";
import { Postgres } from "../Postgres.ts";
import { WorkflowQueue } from "../WorkflowQueue.ts";
import type { CaptureRuns as CaptureRunsService } from "./contracts.ts";

/**
 * Wakes the browser capture steps that wait for a sign-in (ADR 0058). A step that found its
 * sign-in lost waits with `resume_state.signinId`; when the sign-in is saved again, this sets
 * their resume time to now and queues their runs, so they capture at once instead of at their
 * recheck time. The engine reads the step as due and runs it again.
 */

export interface CaptureRunsDeps {
  /** Sets due the waiting steps of this sign-in; the runs they belong to. */
  readonly wakeSteps: (workspaceId: string, signinId: string) => Promise<readonly string[]>;
  /** Sets one waiting step due; whether it was waiting. */
  readonly wakeStep: (runId: string, nodeKey: string) => Promise<boolean>;
  readonly queueRun: (runId: string) => Promise<void>;
}

export function makeCaptureRuns(deps: CaptureRunsDeps): CaptureRunsService {
  return {
    resumeSignin: async (workspaceId, signinId) => {
      const runs = await deps.wakeSteps(workspaceId, signinId);

      await Promise.all([...new Set(runs)].map((runId) => deps.queueRun(runId)));
    },
    resumeStep: async (runId, nodeKey) => {
      if (await deps.wakeStep(runId, nodeKey)) await deps.queueRun(runId);
    },
  };
}

/** The waiting steps of a sign-in, made due now, in one statement. */
export function pgWakeSteps(pool: Pool): CaptureRunsDeps["wakeSteps"] {
  return async (workspaceId, signinId) => {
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
  };
}

/** One waiting step, made due now. */
export function pgWakeStep(pool: Pool): CaptureRunsDeps["wakeStep"] {
  return async (runId, nodeKey) => {
    const { rowCount } = await pool.query(
      `UPDATE workflow_step_run SET resume_at = now()
        WHERE run_id = $1 AND node_key = $2 AND status = 'waiting'`,
      [runId, nodeKey],
    );

    return (rowCount ?? 0) > 0;
  };
}

export class CaptureRuns extends Context.Service<CaptureRuns, CaptureRunsService>()(
  "@comp/api/services/CaptureRuns",
) {
  static readonly layer = Layer.effect(
    CaptureRuns,
    Effect.gen(function* () {
      const pool = yield* Postgres;
      const queue = yield* WorkflowQueue;

      return makeCaptureRuns({
        wakeSteps: pgWakeSteps(pool),
        wakeStep: pgWakeStep(pool),
        queueRun: (runId) => queue.run(runId),
      });
    }),
  ).pipe(Layer.provide([Postgres.layer, WorkflowQueue.layer]));
}
