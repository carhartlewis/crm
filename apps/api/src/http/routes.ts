import { Layer } from "effect";
import { AgentProxyRoutes } from "./agent-proxy-routes.ts";
import { ApiRoutes } from "./api-routes.ts";
import { AuthRoutes } from "./auth-routes.ts";
import { GatewayRoutes } from "./gateway-routes.ts";
import { AgentApiRoutes } from "./internal-api/internal-routes.ts";
import { SyncRoutes } from "./sync/sync-routes.ts";
import { TrackingRoutes } from "./tracking-routes.ts";
import { UsageExportRoutes } from "./usage-routes.ts";
import { WorkflowRoutes } from "./workflow-routes.ts";

/**
 * Every HTTP route but Slack's (`SlackRoutes`): the client-safe `CompApi`, the internal APIs the
 * agents call, and the raw routes (better-auth and desktop sign-in, Electric shapes, the MCP
 * gateway, the agent proxies, the usage CSV and the website snippet). `app/app-layer.ts` provides
 * the services; tests provide fakes.
 */
export const Routes = Layer.mergeAll(
  ApiRoutes,
  AgentApiRoutes,
  UsageExportRoutes,
  TrackingRoutes,
  AuthRoutes,
  SyncRoutes,
  GatewayRoutes,
  AgentProxyRoutes,
  WorkflowRoutes,
);
