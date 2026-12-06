import { BunHttpServer } from "@effect/platform-bun";
import { Config, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { AppConfig } from "../config.ts";
import { ResealAtStart } from "../domains/connections/connections.ts";
import { HubWorker } from "../domains/hub/hub-worker.ts";
import { Routes } from "../http/routes.ts";
import { SlackRoutes } from "../http/slack-routes.ts";
import { BrowserLayer } from "./browser-layers.ts";
import { ComplianceLayer } from "./compliance-layers.ts";
import { ConnectionsLayer } from "./connections-layers.ts";
import { WorkspaceLayer } from "./workspace-layers.ts";
import { PlatformLayer } from "./platform-layer.ts";
import { SharedLayer } from "./shared-layer.ts";
import { DraftsLayer, ToolsLayer, WorkflowsLayer } from "./workflow-layers.ts";

/**
 * Every service, built once, in dependency order from the bottom: platform clients, shared
 * services, the domains, connections and scans, browser evidence, the agent tools, then the
 * workflow engine. Each tier stays exposed to the tiers above it and to the routes.
 */
export const ServicesLayer = WorkflowsLayer.pipe(
  Layer.provideMerge(ToolsLayer),
  Layer.provideMerge(BrowserLayer),
  Layer.provideMerge(ConnectionsLayer),
  Layer.provideMerge(Layer.mergeAll(WorkspaceLayer, ComplianceLayer, DraftsLayer)),
  Layer.provideMerge(SharedLayer),
  Layer.provideMerge(PlatformLayer),
);

/**
 * Background work that no route reads: the hub's BullMQ worker, schedulers and startup
 * provisioning (ADR 0054, 0057), and the one-time credential reseal (spec 9.1.3). The other
 * workers start in their own service's scope (workflow engine, scans, pentests, memory copies).
 */
export const WorkersLayer = Layer.mergeAll(HubWorker.layer, ResealAtStart);

/** The routes, with CORS for the web app's origin. Needs an `HttpServer`. */
export const HttpAppLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* AppConfig;

    const Cors = HttpRouter.cors({ allowedOrigins: [config.webOrigin.origin], credentials: true });

    return HttpRouter.serve(Layer.mergeAll(Routes, SlackRoutes, Cors));
  }),
);

/** The Bun HTTP server on `PORT`. */
export const HttpServerLayer = BunHttpServer.layerConfig({
  port: AppConfig.pipe(Config.map(({ port }) => port)),
});

/** The whole API: the routes and the workers over every service, on the Bun server. */
export const AppLayer = Layer.mergeAll(HttpAppLayer, WorkersLayer).pipe(
  Layer.provide(ServicesLayer),
  Layer.provide(HttpServerLayer),
);
