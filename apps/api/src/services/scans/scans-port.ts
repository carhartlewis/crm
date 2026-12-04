import type { ScanTrigger } from "@comp/core/compliance";
import { Context } from "effect";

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
  ) => Promise<{ readonly scanId: string; readonly active: boolean; readonly txid: number }>;
}

export class ScanQueuePort extends Context.Service<ScanQueuePort, ScanStarter>()(
  "@comp/api/services/scans/ScanQueuePort",
) {}

export class ScansUnavailable extends Error {
  override readonly name = "ScansUnavailable";
}
