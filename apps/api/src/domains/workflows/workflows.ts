import { NotFound } from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { accessOf, type WorkflowActor } from "./drafts/access.ts";
import { EditorAgent } from "./drafts/editor-agent-adapter.ts";
import { WorkflowEngine } from "./engine/workflow-engine.ts";
import { chatMethods } from "./service/chat.ts";
import { CheckResume } from "./service/check-resume.ts";
import { fillMethods } from "./service/fills.ts";
import { runMethods } from "./service/runs.ts";
import { statusMethods } from "./service/status.ts";
import { versionMethods } from "./service/versions.ts";
import { detailOf } from "./service/views.ts";
import { WorkflowAdminStore } from "./workflow-admin-store.ts";
import { draftOf, graphOf } from "./workflow-draft.ts";
import { WorkflowDrafts } from "./workflow-drafts.ts";

export type {
  WorkflowAccess,
  WorkflowActor,
  WorkflowFailure,
} from "./drafts/access.ts";

export { type CreateDraftInput, createWorkflowDraft } from "./workflow-create.ts";

export type { StatusAction } from "./service/status.ts";

export type { FillPress } from "./service/fills.ts";

export { MAX_WAIT_SECONDS, type RunTarget } from "./service/runs.ts";

export { AGENT_OUTPUT_LIMIT, type AgentRunView, agentOutput } from "./service/views.ts";

/**
 * Workflows for members and the `workflows` agent (spec 5.4, 6, 8): drafts, publishing, versions,
 * Compare and Reset to default, status, runs and the editor chat. The engine (`WorkflowEngine`)
 * runs what this service starts; `WorkflowDrafts` holds the draft writes, and `drafts/access.ts`
 * who may do what.
 */
const make = Effect.gen(function* () {
  const store = yield* WorkflowAdminStore;
  const drafts = yield* WorkflowDrafts;
  const engine = yield* WorkflowEngine;
  const agent = yield* EditorAgent;
  const checks = yield* CheckResume;

  // Once, off the start path: rows from before the synced draft columns (ADR 0042).
  yield* store.backfillDraftColumns().pipe(
    Effect.tap((count) =>
      count > 0
        ? Effect.logInfo(`workflows: derived the draft columns of ${count} rows`)
        : Effect.void,
    ),
    Effect.catchCause((cause) =>
      Effect.logError("workflows: deriving the draft columns failed", cause),
    ),
    Effect.forkScoped,
  );

  const access = Effect.fn("Workflows.access")(function* (actor: WorkflowActor, id: string) {
    return yield* accessOf(store, actor, id);
  }, dieOnStoreError);

  const get = Effect.fn("Workflows.get")(function* (actor: WorkflowActor, id: string) {
    return yield* detailOf(store, yield* accessOf(store, actor, id));
  }, dieOnStoreError);

  const stepCode = Effect.fn("Workflows.stepCode")(function* (
    actor: WorkflowActor,
    id: string,
    key: string,
  ) {
    const { workflow } = yield* accessOf(store, actor, id);
    const node = draftOf(workflow.draftDefinition).nodes.find((entry) => entry.key === key);

    if (!node) return yield* new NotFound({ message: "Step not found" });

    const [graphNode] = graphOf({ nodes: [node], edges: [], triggers: [], manual: null }).nodes;

    return { key, code: node.code, node: graphNode };
  }, dieOnStoreError);

  return {
    access,
    get,
    stepCode,
    create: drafts.create,
    editDraft: drafts.editDraft,
    publish: drafts.publish,
    ...statusMethods(store, checks),
    ...versionMethods(store),
    ...runMethods(store, engine),
    ...fillMethods(store, engine),
    ...chatMethods(store, agent),
  };
});

export type WorkflowsService = Effect.Success<typeof make>;

export class Workflows extends Context.Service<Workflows, WorkflowsService>()(
  "@comp/api/workflows/Workflows",
) {
  /**
   * Needs `WorkflowAdminStore`, `WorkflowDrafts`, `WorkflowEngine`, `EditorAgent` and
   * `CheckResume`: their layers in the app, memory stores and fakes in tests.
   */
  static readonly layer = Layer.effect(Workflows, make);
}
