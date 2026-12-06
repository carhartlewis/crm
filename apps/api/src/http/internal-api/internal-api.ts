import { HttpApi } from "effect/http-api";
import {
  AgentCapturesApi,
  AgentContextApi,
  AgentMemoryApi,
  StepToolApi,
  WorkflowSettleApi,
} from "./agent-api.ts";
import { WorkflowEditorApi } from "./editor-api.ts";
import { SlackApi } from "./slack-api.ts";

/**
 * The API's internal JSON endpoints (ADR 0062): what only the agents, the step runner, the Slack
 * channel and the desktop app call. Server-side only; the client-safe contract is `CompApi` in
 * `@comp/core/api`. Paths, statuses and bodies are the ones these callers already read. One
 * `HttpApi` per caller, so each route layer needs only its own services.
 */

/** The agents' memory, context, chat titles and captures, and the workflow engine's hooks. */
export class InternalAgentApi extends HttpApi.make("internalAgent")
  .add(AgentMemoryApi)
  .add(AgentContextApi)
  .add(AgentCapturesApi)
  .add(WorkflowSettleApi)
  .add(StepToolApi) {}

/** The `workflows` agent's view of the workflow it edits (ADR 0038). */
export class InternalEditorApi extends HttpApi.make("internalEditor").add(WorkflowEditorApi) {}

/** Link Slack and the Slack channel's lookups (spec 9.1.1). */
export class InternalSlackApi extends HttpApi.make("internalSlack").add(SlackApi) {}
