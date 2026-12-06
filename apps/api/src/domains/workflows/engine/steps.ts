import type { WorkflowNode } from "@comp/workflows/definition";
import { LIMITS } from "@comp/workflows/model";
import { Effect } from "effect";
import { type StepPatch, type StepRow, WorkflowStore } from "../workflow-store.ts";
import { startAgentStep } from "./agent.ts";
import { BrowserCapture } from "./browser-capture.ts";
import { runCodeStep } from "./code.ts";
import { nowDate, recover } from "./context.ts";
import { planEach } from "./each.ts";
import { BUILTIN_PREVIEW_SUMMARY, MIN_WAIT_MS } from "./keys.ts";
import type { PassContext } from "./types.ts";

/** One step of a pass: built-in, browser capture, `each`, agent or code (spec 5.1 step 4). */

/**
 * A check's built-in step in the engine (ADR 0057). Only a preview reaches it, and stubs it as
 * "would do" with an empty summary, so the added steps can run; a real run's built-in step is
 * the hub's or the scans', and ended before the engine took the run.
 */
const builtinStep = Effect.fnUntraced(function* (context: PassContext, node: WorkflowNode) {
  const store = yield* WorkflowStore;
  const finishedAt = yield* nowDate;

  if (!context.preview) {
    yield* store.updateStep(
      context.run.id,
      node.key,
      { status: "failed", error: "The built-in step runs in Comp AI, not here.", finishedAt },
      ["pending", "waiting"],
    );

    return;
  }

  yield* store.updateStep(
    context.run.id,
    node.key,
    {
      status: "succeeded",
      output: { summary: { batch: 1, written: {}, emitted: 0 } },
      wouldDo: [
        {
          tool: node.builtin?.action ?? "builtin",
          input: {},
          summary: BUILTIN_PREVIEW_SUMMARY,
        },
      ],
      startedAt: finishedAt,
      finishedAt,
    },
    ["pending", "waiting"],
  );
});

/**
 * A browser capture step (ADR 0058): the API's browser runner opens the page with a saved
 * sign-in and attaches the capture as proof. A preview captures nothing and says what it would
 * do. A lost sign-in leaves the step waiting until the sign-in is saved again
 * (`CaptureRuns.resumeSignin`), or until its recheck time.
 */
const browserStep = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  row: StepRow,
) {
  const config = node.browser;

  if (!config) return;

  const store = yield* WorkflowStore;
  const browser = yield* BrowserCapture;
  const startedAt = yield* nowDate;

  if (context.preview) {
    yield* store.updateStep(
      context.run.id,
      node.key,
      {
        status: "succeeded",
        output: null,
        wouldDo: [
          {
            tool: "browser_capture",
            input: { url: config.url, evidenceId: config.evidenceId },
            summary: `Would capture ${config.url} and add it as proof.`,
          },
        ],
        startedAt,
        finishedAt: startedAt,
      },
      ["pending", "waiting"],
    );

    return;
  }

  const claimed = yield* store.updateStep(
    context.run.id,
    node.key,
    { status: "running", attempt: row.attempt + 1, startedAt, finishedAt: null },
    ["pending", "waiting"],
  );

  if (!claimed) return;

  const result = yield* browser.capture({
    workspaceId: context.run.workspaceId,
    runId: context.run.id,
    nodeKey: node.key,
    actsAs: context.run.actsAs,
    runStartedAt: (context.run.startedAt ?? context.run.createdAt).getTime(),
    config,
  });

  const finishedAt = yield* nowDate;

  const patch: StepPatch =
    result.kind === "captured"
      ? {
          status: "succeeded",
          output: result.output,
          log: result.log,
          finishedAt,
          resumeAt: null,
          resumeState: null,
        }
      : result.kind === "needs_login"
        ? {
            status: "waiting",
            resumeAt: new Date(Math.max(result.recheckAt, finishedAt.getTime() + MIN_WAIT_MS)),
            resumeState: { signinId: result.signinId, reason: result.reason ?? "needs_login" },
            log: result.log,
            finishedAt,
          }
        : {
            status: "failed",
            error: result.error,
            finishedAt,
            resumeAt: null,
            resumeState: null,
          };

  yield* store.updateStep(context.run.id, node.key, patch, ["running"]);
});

/** Runs one ready step; a failure in the engine fails the step, not the pass. */
export const executeStep = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  row: StepRow,
  steps: readonly StepRow[],
  computeUsedMs: number,
) {
  const store = yield* WorkflowStore;

  const failStep = Effect.gen(function* () {
    yield* store.updateStep(
      context.run.id,
      node.key,
      {
        status: "failed",
        error: "The workflow engine could not run this step.",
        finishedAt: yield* nowDate,
      },
      ["pending", "running", "waiting"],
    );
  });

  yield* runStep(context, node, row, steps, computeUsedMs).pipe(
    recover(`workflows: step ${context.run.id}/${node.key} failed in the engine`, failStep),
  );
});

const runStep = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  row: StepRow,
  steps: readonly StepRow[],
  computeUsedMs: number,
) {
  const store = yield* WorkflowStore;

  if (node.builtin) return yield* builtinStep(context, node);

  if (node.browser) return yield* browserStep(context, node, row);

  if (node.each) return yield* planEach(context, node, row, steps);

  if (node.agent) return yield* startAgentStep(context, node, row, steps);

  if (computeUsedMs >= LIMITS.runComputeMs) {
    yield* store.updateStep(
      context.run.id,
      node.key,
      {
        status: "failed",
        error: "The run used its 30 minutes of compute.",
        finishedAt: yield* nowDate,
      },
      ["pending", "waiting"],
    );

    return;
  }

  return yield* runCodeStep(context, node, row, steps);
});
