import { defineDynamic, defineInstructions } from "eve/instructions";
import { turnCaller } from "../lib/caller.ts";
import { apiForCaller } from "../lib/editor-api.ts";
import { workflowContextInstructions } from "../lib/workflow-context.ts";

/** The chat's workflow, read once per turn, so the agent knows what it edits and who may. */
export default defineDynamic(async (ctx) => {
  const caller = turnCaller(ctx.session.auth);

  if (!caller || !ctx.turn) return null;

  const content = await ctx.memo(`workflow-context:${ctx.turn.id}`, async () => {
    try {
      const view = await apiForCaller(caller).getWorkflow();

      return view.ok ? workflowContextInstructions(view.value) : null;
    } catch {
      return null;
    }
  });

  return content ? defineInstructions({ content }) : null;
});
