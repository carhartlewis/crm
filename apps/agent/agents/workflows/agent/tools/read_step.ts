import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { readStep, readStepInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Read one draft step's code and settings by its key. Read a step before you change its code; copy the text for replace_in_step_code from here.",
  inputSchema: readStepInput,
  label: { start: ({ key }) => `Read step ${key}` },
  execute: (input, ctx) => readStep(apiForTurn(ctx), input),
});
