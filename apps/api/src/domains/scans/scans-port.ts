import type { ScanTrigger } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import type { ScansUnavailable } from "./errors.ts";
import type { StartedScan } from "./scan-store.ts";
import { Scans } from "./scans.ts";

/**
 * What `Connections` needs from the scans (spec 9.1.5): a scan of one connection, queued. The
 * `Scans` service implements it (it inserts the `vendor_scan` and adds the `scan` job, or returns
 * the active scan when one runs); `Connections` calls it after a connect and for Scan now.
 */
export interface ScanStarter {
  readonly enqueue: (
    connectionId: string,
    trigger: ScanTrigger,
    /** The member who pressed Scan now; the scan's run records them (ADR 0057). */
    startedBy?: string | null,
  ) => Effect.Effect<StartedScan, ScansUnavailable>;
}

export class ScanQueuePort extends Context.Service<ScanQueuePort, ScanStarter>()(
  "@comp/api/scans/ScanQueuePort",
) {
  /** `Scans.enqueue`. Requires `Scans`. */
  static readonly layer = Layer.effect(
    ScanQueuePort,
    Effect.gen(function* () {
      const scans = yield* Scans;

      return ScanQueuePort.of({ enqueue: scans.enqueue });
    }),
  );
}

export { ScansUnavailable } from "./errors.ts";
