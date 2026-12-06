import { gatewayJev } from "@comp/memory/jev-gateway";
import { defineChannel, POST } from "eve/channels";
import { compProxy } from "../../../../shared/comp-auth.ts";
import { handleJudgePage } from "../lib/page-judge-route.ts";

const auth = compProxy(process.env["AGENT_PROXY_SECRET"]);

// Jev runs on the Vercel AI Gateway; without credentials every judgement waits (ADR 0061).
const jev =
  process.env["AI_GATEWAY_API_KEY"] || process.env["VERCEL_OIDC_TOKEN"] ? gatewayJev() : null;

// The API asks here what each scheduled capture's page shows (ADR 0061).
export default defineChannel({
  routes: [POST("/eve/v1/captures/judge", (request) => handleJudgePage(request, { auth, jev }))],
});
