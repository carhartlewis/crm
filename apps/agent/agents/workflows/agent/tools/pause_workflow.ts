import { defineTool } from "eve/tools";
import { promptFor, statusApproval } from "../lib/approvals.ts";
import { apiForTurn } from "../lib/editor-api.ts";
import { noInput, pause } from "../lib/editor-tools.ts";
import { guardedApproval } from "../lib/guarded-approval.ts";

export default defineTool({
  description:
    "Pause this workflow so it stops running until it is resumed; its triggers stay set. The member confirms in a dialog first. Call it only when the member asks.",
  inputSchema: noInput,
  label: { start: () => "Pause the workflow" },
  approval: {
    request: (ctx) =>
      guardedApproval(() => statusApproval({ callId: ctx.callId, api: apiForTurn(ctx) }, "pause")),
    prompt: ({ callId }) => promptFor(callId, "Pause this workflow?"),
  },
  execute: (_input, ctx) => pause(apiForTurn(ctx)),
});
