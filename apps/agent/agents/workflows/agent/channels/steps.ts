import { defineChannel, POST } from "eve/channels";
import { compProxy } from "../../../../shared/comp-auth.ts";
import { handleRunStep } from "../lib/steps-route.ts";
import { localWorkflows } from "../sandbox.ts";

const auth = compProxy(process.env["AGENT_PROXY_SECRET"]);

// The engine runs each code step here (spec 5.2): `/eve/workflows/v1/steps/run` when deployed,
// `/eve/v1/steps/run` from `eve dev`.
export default defineChannel({
  routes: [
    POST("/eve/v1/steps/run", (request, { invokeTool }) =>
      handleRunStep(request, { auth, invokeTool, ephemeral: localWorkflows }),
    ),
  ],
});
