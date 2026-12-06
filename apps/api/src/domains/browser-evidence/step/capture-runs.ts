import { Context, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { WorkflowQueue } from "../../workflows/engine/workflow-queue.ts";
import type { CaptureRuns as CaptureRunsService } from "../contracts.ts";
import { CaptureRunsStore } from "./capture-runs-store.ts";

/**
 * Wakes the browser capture steps that wait for a sign-in (ADR 0058). A step that found its
 * sign-in lost waits with `resume_state.signinId`; when the sign-in is saved again, this sets
 * their resume time to now and queues their runs, so they capture at once instead of at their
 * recheck time. The engine reads the step as due and runs it again.
 */
export class CaptureRuns extends Context.Service<CaptureRuns, CaptureRunsService>()(
  "@comp/api/browser-evidence/CaptureRuns",
) {
  /** Needs `CaptureRunsStore` and `WorkflowQueue`. */
  static readonly layer = Layer.effect(
    CaptureRuns,
    Effect.gen(function* () {
      const store = yield* CaptureRunsStore;
      const queue = yield* WorkflowQueue;

      const resumeSignin = Effect.fn("CaptureRuns.resumeSignin")(function* (
        workspaceId: string,
        signinId: string,
      ) {
        const runs = yield* store.wakeSteps(workspaceId, signinId);

        yield* Effect.forEach(new Set(runs), (runId) => queue.run(runId), {
          concurrency: "unbounded",
          discard: true,
        });
      }, dieOnStoreError);

      const resumeStep = Effect.fn("CaptureRuns.resumeStep")(function* (
        runId: string,
        nodeKey: string,
      ) {
        if (yield* store.wakeStep(runId, nodeKey)) yield* queue.run(runId);
      }, dieOnStoreError);

      return CaptureRuns.of({ resumeSignin, resumeStep });
    }),
  );
}
