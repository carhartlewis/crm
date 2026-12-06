import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { createFixtureRunner } from "./fixture-runner.ts";
import { ScanRunnerPort } from "./runner.ts";
import { ScanJobs } from "./scan-jobs.ts";
import { memoryScanJobs } from "./scan-jobs-memory.ts";
import { ScanStore, type ScanStoreService } from "./scan-store.ts";
import { createMemoryScanStore } from "./scan-store-memory.ts";
import { Scans, type ScansService } from "./scans.ts";
import { type ScanSession, ScanSessionPort, type ScanSessionUnavailable } from "./sessions.ts";

/**
 * `Scans` for tests: its layer over a memory store (or `store`, such as `pgScanStore` in an
 * integration test), a fixture runner, memory jobs and the given sessions, on a `TestClock` that
 * starts at `start`. `advance` moves the clock before the next call; `clock` replaces it with the
 * test's own time. Each method runs the service's effect and settles with its value or failure.
 */
export function scansHarness(options: {
  readonly start: number;
  readonly session: (connectionId: string) => Effect.Effect<ScanSession, ScanSessionUnavailable>;
  readonly store?: ScanStoreService;
  readonly clock?: () => number;
}) {
  const memory = createMemoryScanStore(() => createId(ID_PREFIXES.vendor_finding));
  const runner = createFixtureRunner();
  const queue = memoryScanJobs();
  let now = options.start;

  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Scans.layer.pipe(
        Layer.provide([
          Layer.succeed(ScanStore, options.store ?? memory.store),
          Layer.succeed(ScanRunnerPort, runner),
          Layer.succeed(ScanSessionPort, { open: options.session }),
          Layer.succeed(ScanJobs, queue.jobs),
        ]),
      ),
      TestClock.layer(),
    ),
  );

  /** Runs `effect` at the harness's time. */
  const run = <A, E>(effect: Effect.Effect<A, E, Scans>) =>
    runtime.runPromise(TestClock.setTime(options.clock?.() ?? now).pipe(Effect.andThen(effect)));

  const invoke = <A, E>(method: (scans: ScansService) => Effect.Effect<A, E>) =>
    run(
      Effect.gen(function* () {
        return yield* method(yield* Scans);
      }),
    );

  return {
    memory,
    runner,
    queued: queue.queued,
    run,
    scans: {
      start: (...args: Parameters<ScansService["start"]>) =>
        invoke((scans) => scans.start(...args)),
      run: (scanId: string) => invoke((scans) => scans.run(scanId)),
      tick: () => invoke((scans) => scans.tick()),
      scanNow: (...args: Parameters<ScansService["scanNow"]>) =>
        invoke((scans) => scans.scanNow(...args)),
    },
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}
