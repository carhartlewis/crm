import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { rename, renameInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Rename this workflow's draft, and optionally set its description. Never rename a workflow whose name the member chose.",
  inputSchema: renameInput,
  label: { start: ({ name }) => `Rename to ${name}` },
  execute: (input, ctx) => rename(apiForTurn(ctx), input),
});
