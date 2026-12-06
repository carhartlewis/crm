import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { WorkflowQueue } from "../../workflows/engine/workflow-queue.ts";
import { CaptureRuns } from "./capture-runs.ts";
import { CaptureRunsStore, type CaptureRunsStoreService } from "./capture-runs-store.ts";

/** The service over a fake store and a queue that records the runs it was given. */
function setup(store: CaptureRunsStoreService) {
  const queued: string[] = [];

  const layer = CaptureRuns.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(CaptureRunsStore, store),
        Layer.mock(WorkflowQueue, {
          // SAFETY: `CaptureRuns` only calls `run`; the BullMQ queue is never read.
          queue: undefined as never,
          run: (runId: string) =>
            Effect.sync(() => {
              queued.push(runId);
            }),
        }),
      ),
    ),
  );

  const run = <A>(effect: Effect.Effect<A, never, CaptureRuns>) =>
    Effect.runPromise(Effect.provide(effect, layer));

  return { queued, run };
}

test("resumeSignin wakes the sign-in's waiting steps and queues each run once", async () => {
  const woke: [string, string][] = [];

  const { queued, run } = setup({
    wakeSteps: (workspaceId, signinId) =>
      Effect.sync(() => {
        woke.push([workspaceId, signinId]);

        return ["wfr_1", "wfr_2", "wfr_1"];
      }),
    wakeStep: () => Effect.succeed(false),
  });

  await run(
    Effect.gen(function* () {
      yield* (yield* CaptureRuns).resumeSignin("ws_1", "bsn_1");
    }),
  );

  expect(woke).toEqual([["ws_1", "bsn_1"]]);
  expect(queued.toSorted()).toEqual(["wfr_1", "wfr_2"]);
});

test("resumeStep queues the run only when the step was waiting", async () => {
  const waiting = new Set(["wfr_1/capture"]);

  const { queued, run } = setup({
    wakeSteps: () => Effect.succeed([]),
    wakeStep: (runId, nodeKey) => Effect.sync(() => waiting.delete(`${runId}/${nodeKey}`)),
  });

  await run(
    Effect.gen(function* () {
      const runs = yield* CaptureRuns;

      yield* runs.resumeStep("wfr_1", "capture");
      yield* runs.resumeStep("wfr_1", "capture");
    }),
  );

  expect(queued).toEqual(["wfr_1"]);
});
