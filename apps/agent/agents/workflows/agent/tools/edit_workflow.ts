import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { editWorkflow, editWorkflowInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Change this workflow's draft with a list of edits, applied in order and saved together; if one fails, nothing is saved and the answer says why. Ops: add_step (a new step; `after` lists what it waits for: step keys or trigger), update_step (only the fields that change, never code), edit_step_code (the step's whole new code), replace_in_step_code (replace text that occurs once in the code), remove_step, set_edges (every edge; replaces the old list). Put one step in each edit, in graph order. Each call saves an undo point. It never publishes. The answer lists the problems that still block publishing.",
  inputSchema: editWorkflowInput,
  label: { start: () => "Change the draft" },
  execute: (input, ctx) => editWorkflow(apiForTurn(ctx), input),
});
