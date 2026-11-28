import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { setManualInput, setManualInputInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Set what a manual run asks for (the fields the Run button shows), or null for nothing. Steps read the values as inputs.manual.<name>. Any published workflow can be run by hand; this only adds inputs.",
  inputSchema: setManualInputInput,
  label: { start: () => "Set the manual input" },
  execute: (input, ctx) => setManualInput(apiForTurn(ctx), input),
});
