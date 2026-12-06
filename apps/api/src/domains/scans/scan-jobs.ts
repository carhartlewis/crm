import { Context, type Effect, Layer, type Scope } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { bullmqScanJobs } from "./scans-bullmq.ts";

/**
 * The scans' queue (spec 9.1.5): the `scan` job of each scan, the 5-minute `scan-tick`, and the
 * worker that runs both. BullMQ in the API (`scans-bullmq.ts`), memory in tests
 * (`scan-jobs-memory.ts`).
 */

/** What each job runs: the owning layer's effects, run through its runner. */
export interface ScanJobHandlers {
  readonly tick: Effect.Effect<void>;
  readonly scan: (scanId: string) => Effect.Effect<void>;
}

export interface ScanJobsService {
  /** Adds the `scan` job of a scan (job id `scan.<scanId>`). */
  readonly scan: (scanId: string) => Effect.Effect<void, StoreError>;
  /**
   * Starts the worker in the caller's scope; it runs each job through `handlers`. Closing the
   * scope closes the worker, which lets running scans finish first.
   */
  readonly work: (handlers: ScanJobHandlers) => Effect.Effect<void, never, Scope.Scope>;
}

export class ScanJobs extends Context.Service<ScanJobs, ScanJobsService>()(
  "@comp/api/scans/ScanJobs",
) {
  /** The `scans` queue on BullMQ, with its tick scheduler. Requires `AppConfig`. */
  static readonly layer = Layer.effect(ScanJobs, bullmqScanJobs);
}
