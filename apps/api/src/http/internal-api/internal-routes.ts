import { Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  AgentCapturesHandlers,
  AgentContextHandlers,
  AgentMemoryHandlers,
  StepToolHandlers,
  WorkflowSettleHandlers,
} from "./agent-handlers.ts";
import { WorkflowEditorHandlers } from "./editor-handlers.ts";
import { InternalAgentApi, InternalEditorApi, InternalSlackApi } from "./internal-api.ts";
import { SlackHandlers, slackChannelLayer, slackSessionLayer } from "./slack-handlers.ts";
import {
  agentTokenLayer,
  editorTokenLayer,
  settleTokenLayer,
  stepTokenLayer,
} from "./token-layers.ts";

/** The agents' routes (`InternalAgentApi`), with the gateway's token checks. */
export const AgentApiRoutes = HttpApiBuilder.layer(InternalAgentApi).pipe(
  Layer.provide([
    AgentMemoryHandlers,
    AgentContextHandlers,
    AgentCapturesHandlers,
    WorkflowSettleHandlers,
    StepToolHandlers,
  ]),
  Layer.provide([agentTokenLayer, settleTokenLayer, stepTokenLayer]),
);

/** The `workflows` agent's editor routes (`InternalEditorApi`). */
export const EditorApiRoutes = HttpApiBuilder.layer(InternalEditorApi).pipe(
  Layer.provide(WorkflowEditorHandlers),
  Layer.provide(editorTokenLayer),
);

/** Link Slack and the Slack channel (`InternalSlackApi`). */
export const SlackApiRoutes = HttpApiBuilder.layer(InternalSlackApi).pipe(
  Layer.provide(SlackHandlers),
  Layer.provide([slackSessionLayer, slackChannelLayer]),
);
