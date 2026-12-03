import { localDev } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { workflowProxy } from "../lib/caller.ts";

// Only the Comp AI API, which checks that the member may read the workflow before it forwards a
// chat (spec 6) and names it in `x-comp-workflow-id`; same-machine callers in `eve dev` only.
// The tools act on that one workflow and take no workflow ID.
export default eveChannel({
  auth: [workflowProxy(process.env["AGENT_PROXY_SECRET"]), localDev()],
});
