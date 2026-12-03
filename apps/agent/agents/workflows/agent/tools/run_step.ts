import { RUNNER_SOURCE } from "@comp/workflows/runner";
import { defineTool } from "eve/tools";
import { runStep, runStepInput } from "../lib/run-step.ts";
import { COMP_API_PRINCIPAL } from "../lib/steps-route.ts";
import { environment, localWorkflows } from "../sandbox.ts";

/**
 * Runs one code step in this call's sandbox (spec 5.2). Only the steps channel calls it, through
 * `invokeTool` as the API; the model has no use for it, so it stays out of the tool list and
 * refuses any other caller.
 */
export default defineTool({
  description: "Run one workflow code step in the sandbox. Only the workflow engine calls this.",
  deferred: true,
  availableInSubagents: false,
  inputSchema: runStepInput,
  async execute(input, ctx) {
    const caller = ctx.session.auth.current;

    if (caller?.principalType !== "service" || caller.principalId !== COMP_API_PRINCIPAL) {
      throw new Error("Only the workflow engine runs steps.");
    }

    const sandbox = await ctx.getSandbox(environment);

    return runStep(sandbox, input, RUNNER_SOURCE, { useStdioGateway: localWorkflows });
  },
});
