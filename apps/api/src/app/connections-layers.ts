import { Layer } from "effect";
import { ApiKeyChecker } from "../domains/connections/api-key-checker.ts";
import { AwsSts } from "../domains/connections/aws/aws-sts.ts";
import { ConnectionSettings } from "../domains/connections/connection-settings.ts";
import { ConnectionStore } from "../domains/connections/connections-store.ts";
import { Connections } from "../domains/connections/connections.ts";
import { scanSessionsLayer } from "../domains/connections/scan-sessions.ts";
import { SlackLink } from "../domains/connections/slack-link/slack-link.ts";
import { SlackOAuth } from "../domains/connections/slack-link/slack-oauth.ts";
import { ConnectionUpstreams } from "../domains/connections/upstreams.ts";
import { ScanRunnerPort } from "../domains/scans/runner.ts";
import { ScanJobs } from "../domains/scans/scan-jobs.ts";
import { ScanStore } from "../domains/scans/scan-store.ts";
import { ScanQueuePort } from "../domains/scans/scans-port.ts";
import { Scans } from "../domains/scans/scans.ts";

/**
 * Scans over their store, runner and jobs, with the `scans` worker in their scope. They open a
 * connection's session through `scanSessionsLayer`, which needs the connection stores but not
 * `Connections`, so there is no cycle.
 */
export const ScansLayer = Scans.layer.pipe(
  Layer.provide([ScanStore.layer, ScanRunnerPort.layer, ScanJobs.layer, scanSessionsLayer]),
);

/**
 * Connections and scans. `Connections` starts a scan through `ScanQueuePort`; both services stay
 * exposed (routes, tools, browser sign-ins). Needs the domain, shared and platform layers.
 */
const ConnectionsAndScans = Connections.layer.pipe(
  Layer.provide([ConnectionUpstreams.layer, ScanQueuePort.layer]),
  Layer.provideMerge(ScansLayer),
  Layer.provide([
    ConnectionStore.layer,
    ConnectionSettings.layer,
    AwsSts.layer,
    ApiKeyChecker.layer,
  ]),
);

/** Connections and scans, with Link Slack over Slack's OAuth (`SlackOAuth`, Redis and fetch). */
export const ConnectionsLayer = SlackLink.layer.pipe(
  Layer.provide(SlackOAuth.layer),
  Layer.provideMerge(ConnectionsAndScans),
);
