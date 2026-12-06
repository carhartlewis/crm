import { Effect, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { EditorAgent, type EditorAgentService, agentDown } from "./drafts/editor-agent-adapter.ts";
import {
  WorkflowEngine,
  type WorkflowEngineService,
  WorkflowRunRefused,
} from "./engine/workflow-engine.ts";
import { CheckResume } from "./service/check-resume.ts";
import { WorkflowAdminStore, type WorkflowAdminStoreService } from "./workflow-admin-store.ts";
import { WorkflowDrafts } from "./workflow-drafts.ts";
import { Workflows, type WorkflowsService } from "./workflows.ts";

/**
 * Test support for the `Workflows` service: its layer over a memory admin store with a fake
 * engine, editor agent and check resume, on a `TestClock`.
 */

const refused = () =>
  Effect.fail(new WorkflowRunRefused({ reason: "unavailable", message: "No engine in tests." }));

/** An engine that refuses every run; override what a test watches. */
export function fakeEngine(overrides: Partial<WorkflowEngineService> = {}): WorkflowEngineService {
  return {
    available: true,
    startRun: refused,
    startPresetRun: refused,
    cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
    wake: () => Effect.void,
    settle: () => Effect.succeed({ ok: false, status: 404, message: "No engine in tests." }),
    runLive: () => Effect.succeed(false),
    ...overrides,
  };
}

/** An editor agent that is down (no agent secret). */
export const agentOff: EditorAgentService = {
  startSession: () => Effect.fail(agentDown()),
  readEvents: () => Effect.fail(agentDown()),
  forward: () => Effect.fail(agentDown()),
};

export interface WorkflowsFakes {
  readonly engine?: WorkflowEngineService;
  readonly agent?: EditorAgentService;
  /** Called after a check's resume commits. */
  readonly resumed?: (workspaceId: string, check: string) => void;
}

/** `Workflows` and `WorkflowDrafts` over the store, with the fakes. */
export function workflowsLayer(store: WorkflowAdminStoreService, fakes: WorkflowsFakes = {}) {
  const deps = Layer.mergeAll(
    Layer.succeed(WorkflowAdminStore, store),
    Layer.succeed(WorkflowEngine, fakes.engine ?? fakeEngine()),
    Layer.succeed(EditorAgent, fakes.agent ?? agentOff),
    Layer.succeed(CheckResume, {
      resumed: (workspaceId, check) => Effect.sync(() => fakes.resumed?.(workspaceId, check)),
    }),
  );

  const drafts = WorkflowDrafts.layer.pipe(Layer.provide(deps));

  return Layer.mergeAll(Workflows.layer.pipe(Layer.provide(Layer.merge(deps, drafts))), drafts);
}

/**
 * The service from its layer, with a runtime on a `TestClock` for the calls that wait. The
 * service's methods need nothing, so tests may also run them with `Effect.runPromise`.
 */
export function workflowsFor(store: WorkflowAdminStoreService, fakes: WorkflowsFakes = {}) {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(workflowsLayer(store, fakes), TestClock.layer()),
  );

  const workflows: WorkflowsService = runtime.runSync(Effect.service(Workflows));

  return { workflows, runtime };
}
