import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { previewRun, previewRunInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Start a preview run of the draft as it is now. Reads are real; every write is recorded as would-do and never made; agent steps run in Plan mode; an each step runs only its first 3 batches; nothing is published. It answers at once with the run's ID. Then call get_run with that runId and waitSeconds 120.",
  inputSchema: previewRunInput,
  label: { start: () => "Start a preview" },
  execute: (input, ctx) => previewRun(apiForTurn(ctx), input),
});
