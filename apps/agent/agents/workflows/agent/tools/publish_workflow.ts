import { defineTool } from "eve/tools";
import { publishApproval, promptFor } from "../lib/approvals.ts";
import { apiForTurn } from "../lib/editor-api.ts";
import { publish, publishInput } from "../lib/editor-tools.ts";
import { guardedApproval } from "../lib/guarded-approval.ts";

export default defineTool({
  description:
    "Publish this workflow's draft so it runs. The member confirms in a dialog that lists how it starts, the tools it may call (writes marked) and its agent steps. Call it only when the member asks to publish.",
  inputSchema: publishInput,
  label: { start: () => "Publish the workflow" },
  approval: {
    request: (ctx) =>
      guardedApproval(() =>
        publishApproval({ callId: ctx.callId, api: apiForTurn(ctx) }, ctx.toolInput?.note ?? ""),
      ),
    prompt: ({ callId }) => promptFor(callId, "Publish this workflow?"),
  },
  execute: (input, ctx) => publish(apiForTurn(ctx), input),
});
