import { defineTool } from "eve/tools";
import { promptFor, statusApproval } from "../lib/approvals.ts";
import { apiForTurn } from "../lib/editor-api.ts";
import { noInput, resume } from "../lib/editor-tools.ts";
import { guardedApproval } from "../lib/guarded-approval.ts";

export default defineTool({
  description:
    "Resume a paused workflow so it runs again. The member confirms in a dialog first. Call it only when the member asks.",
  inputSchema: noInput,
  label: { start: () => "Resume the workflow" },
  approval: {
    request: (ctx) =>
      guardedApproval(() => statusApproval({ callId: ctx.callId, api: apiForTurn(ctx) }, "resume")),
    prompt: ({ callId }) => promptFor(callId, "Resume this workflow?"),
  },
  execute: (_input, ctx) => resume(apiForTurn(ctx)),
});
