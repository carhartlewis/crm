import { defineAgent, defineDynamic } from "eve";
import { pickModel } from "./lib/pick-model.ts";

export default defineAgent({
  // GLM 5.3 Fast through the Vercel AI Gateway, or Claude Haiku 5.5 once the member attaches an
  // image (`pickModel`). Both have zero-retention providers.
  model: defineDynamic(async (ctx) => pickModel(await ctx.messages())),
  // GLM thinks at length by default: long thinking slows each step, and sometimes it spends the
  // whole step thinking and answers nothing ("The model did not return a response").
  reasoning: "low",
  // No shell, file, search or agent-copy tools: the model reaches only the tools in
  // agent/tools. The sandbox is for typechecking step code (`check_step`) and running it
  // (`run_step`, called only by the engine).
  defaultTools: false,
  limits: {
    // The cost cap is the real guard against a runaway loop (as in comp-neo). Usage counts since
    // the last approved Continue.
    sessionUsage: ({ window }) => (window.costUsd ?? 0) >= 25,
    // A workflow's chat can be continued for 30 days; then eve ends the session.
    sessionTimeoutMs: 30 * 24 * 60 * 60 * 1000,
  },
});
