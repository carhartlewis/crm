import { defineTool } from "eve/tools";
import { z } from "zod";
import { checkStep } from "../lib/check-step.ts";
import { apiForTurn } from "../lib/editor-api.ts";
import { stepKey } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Typecheck one step's code against the step SDK's types for this workflow's tools. Call it after every code edit. It answers ok, or the type errors with their lines. Leave out code to check the saved code.",
  inputSchema: z.object({
    key: stepKey,
    code: z
      .string()
      .max(64 * 1024)
      .optional()
      .describe("Code to check instead of the saved code. Usually leave it out."),
  }),
  label: { start: ({ key }) => `Check step ${key}` },
  execute: (input, ctx) =>
    checkStep(
      { api: apiForTurn(ctx), sandbox: () => ctx.getSandbox(), signal: ctx.abortSignal },
      input,
    ),
});
