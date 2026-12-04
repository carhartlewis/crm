import { Layer } from "effect";
import { Connections } from "./Connections.ts";
import { Scans } from "./scans/Scans.ts";

/**
 * `Connections` with its scan queue. `Connections` queues a connect's first scan through
 * `Scans.port`; the scans open their sessions through `Connections.scanSessions`, which needs no
 * scan queue (spec 9.1.5). One value, so every layer that needs it shares one instance.
 */
export const ConnectionsLive = Connections.live.pipe(
  Layer.provide(Scans.port.pipe(Layer.provide(Scans.live))),
);
