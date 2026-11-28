import { defineTool } from "eve/tools";
import { apiForTurn } from "../lib/editor-api.ts";
import { setSchedule, setScheduleInput } from "../lib/editor-tools.ts";

export default defineTool({
  description:
    "Set when the draft runs on a schedule: `every` (hour, day or week; the workflow picks its own minute) or a five-field `cron` (at most every 15 minutes), each in an IANA time zone. It replaces the draft's schedule and keeps its event triggers. Pass null to remove the schedule. Prefer `every` unless the member names a time.",
  inputSchema: setScheduleInput,
  label: { start: () => "Set the schedule" },
  execute: (input, ctx) => setSchedule(apiForTurn(ctx), input),
});
