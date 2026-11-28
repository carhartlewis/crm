import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { setEventTrigger, setEventTriggerInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Set the events that start the draft. Send every event that should start it: the list replaces the draft's event triggers and keeps its schedule. An empty list removes them. A run an event starts gets inputs.event with the event type and the subject's ID.",
  inputSchema: setEventTriggerInput,
  label: { start: () => "Set the event triggers" },
  execute: (input, ctx) => setEventTrigger(apiForTurn(ctx), input),
});
