import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { listTools, listToolsInput } from "../lib/editor-tools.ts";
import { untrustedOutput } from "../lib/untrusted.ts";

export default defineTool({
  description:
    "List the tools a step can be granted: Comp AI's tools (call them as comp.tools.<name>) and the member's connected apps' tools (comp.apps(connectionId).<name>), each with read or write access. Without names it gives a short list; with names it gives those tools in full, with their input schemas. Take every input field from here.",
  inputSchema: listToolsInput,
  label: { start: () => "List the tools" },
  execute: (input, ctx) => listTools(apiForTurn(ctx), input),
  toModelOutput: untrustedOutput("tools"),
});
