import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { getWorkflow, getWorkflowInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Read this chat's workflow: name, status, whether it is a system workflow, whether the member may edit it, its draft steps (no code; hasCode says which have some), edges, triggers, manual input and the problems that block publishing. Call it before you change anything, and again after a change you did not make.",
  inputSchema: getWorkflowInput,
  label: { start: () => "Read the workflow" },
  execute: (_input, ctx) => getWorkflow(apiForTurn(ctx)),
});
