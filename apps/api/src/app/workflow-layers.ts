import { Layer } from "effect";
import { CompDirectory } from "../domains/comp-tools/comp-directory.ts";
import { CompTools } from "../domains/comp-tools/comp-tools.ts";
import { EditorAgent } from "../domains/workflows/drafts/editor-agent-adapter.ts";
import { BrowserCapture } from "../domains/workflows/engine/browser-capture.ts";
import { EngineCore } from "../domains/workflows/engine/engine.ts";
import { EngineJobs, StepAccess } from "../domains/workflows/engine/ports.ts";
import { AgentSessions } from "../domains/workflows/engine/sessions.ts";
import { WorkflowSlots } from "../domains/workflows/engine/slots.ts";
import { StepRunner } from "../domains/workflows/engine/step-client.ts";
import { WorkflowEngine } from "../domains/workflows/engine/workflow-engine.ts";
import { CheckResume } from "../domains/workflows/service/check-resume.ts";
import { WorkflowAdminStore } from "../domains/workflows/workflow-admin-store.ts";
import { WorkflowDrafts } from "../domains/workflows/workflow-drafts.ts";
import { Provisioning } from "../domains/workflows/workflow-provision.ts";
import { StepTool, StepToolSources } from "../domains/workflows/workflow-step-tool.ts";
import { Workflows } from "../domains/workflows/workflows.ts";

/**
 * Workflow drafts and system workflow provisioning: no engine, so the agent tools can use them.
 * The admin store and the editor agent stay exposed for `Workflows`.
 */
export const DraftsLayer = Layer.mergeAll(WorkflowDrafts.layer, Provisioning.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(WorkflowAdminStore.layer, EditorAgent.layer)),
);

/** The agent tools (`CompTools`) over the company directory. */
export const ToolsLayer = CompTools.layer.pipe(Layer.provide(CompDirectory.layer));

/**
 * The workflow engine over its core and ports. With the agent secret it starts the BullMQ
 * worker, the minute schedulers and the delayed cut-over in its scope.
 */
export const EngineLayer = WorkflowEngine.layer.pipe(
  Layer.provide(EngineCore.layer),
  Layer.provide([
    WorkflowSlots.layer,
    EngineJobs.layer,
    StepRunner.layer,
    AgentSessions.layer,
    StepAccess.layer,
    BrowserCapture.layer,
  ]),
);

/**
 * Workflows (with the draft-column backfill in scope) and the workflow agent's step tool. The
 * engine stays exposed for the routes. Needs every layer below it.
 */
export const WorkflowsLayer = Layer.mergeAll(Workflows.layer, StepTool.layer).pipe(
  Layer.provide([CheckResume.layer, StepToolSources.layer]),
  Layer.provideMerge(EngineLayer),
);
