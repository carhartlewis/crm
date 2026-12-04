import { expect, test } from "bun:test";
import { makeCaptureRuns } from "./capture-runs.ts";

test("resumeSignin wakes the sign-in's waiting steps and queues each run once", async () => {
  const woke: [string, string][] = [];
  const queued: string[] = [];

  const runs = makeCaptureRuns({
    wakeSteps: async (workspaceId, signinId) => {
      woke.push([workspaceId, signinId]);

      return ["wfr_1", "wfr_2", "wfr_1"];
    },
    wakeStep: async () => false,
    queueRun: async (runId) => {
      queued.push(runId);
    },
  });

  await runs.resumeSignin("ws_1", "bsn_1");

  expect(woke).toEqual([["ws_1", "bsn_1"]]);
  expect(queued.toSorted()).toEqual(["wfr_1", "wfr_2"]);
});

test("resumeStep queues the run only when the step was waiting", async () => {
  const queued: string[] = [];
  const waiting = new Set(["wfr_1/capture"]);

  const runs = makeCaptureRuns({
    wakeSteps: async () => [],
    wakeStep: async (runId, nodeKey) => waiting.delete(`${runId}/${nodeKey}`),
    queueRun: async (runId) => {
      queued.push(runId);
    },
  });

  await runs.resumeStep("wfr_1", "capture");
  await runs.resumeStep("wfr_1", "capture");

  expect(queued).toEqual(["wfr_1"]);
});
