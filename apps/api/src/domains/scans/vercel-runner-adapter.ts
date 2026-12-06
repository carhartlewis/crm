import type { ScanBase } from "@comp/integrations";
import { Clock, Config, Effect, Option, Redacted } from "effect";
import { Kv } from "../../platform/kv.ts";
import { ScanRunnerError } from "./errors.ts";
import type { RawScanOutput } from "./findings.ts";
import { SCAN_PATHS, SCAN_RUNTIME, scanCommand } from "./prowler.ts";
import { SCAN_SETUP, scanBaseName, SETUP_HOSTS } from "./prowler-setup.ts";
import type { ScanRun, ScanRunner } from "./runner.ts";
import type { SandboxHandle, SandboxSdk, SnapshotStore } from "./sandbox-adapter.ts";
import { scanBaseOf, scanEnvironment, type ScanEnvironment, scanNetwork } from "./scan-targets.ts";
import { vercelSandboxSdk } from "./vercel-sdk-adapter.ts";

/**
 * `ScanRunner` on Vercel Sandbox (spec 9.1.5), ported from comp-neo's
 * `packages/cloud-scans/src/full-sandboxes.ts`. One sandbox per scan, with 2 vCPUs and a timeout
 * of 60 minutes, from the base snapshot of its provider: the pinned Prowler, plus PowerShell for
 * Azure and Microsoft 365. Only a base build reaches the package hosts, and it has no credential.
 * A scan sandbox reaches only the provider's hosts while Prowler runs, and no host after: the
 * worker reads the output files out, and the sandbox never reaches the Comp AI API. Each SDK call
 * is one effect; a rejection the runner does not name fails the scan as `internal`.
 */

export interface VercelRunnerConfig {
  readonly sdk: SandboxSdk;
  readonly snapshots: SnapshotStore;
  /** The sandbox region, part of the base's name. */
  readonly region: string;
  readonly rebuild?: string | undefined;
}

const MINUTE_MS = 60_000;

/** A scan sandbox's lifetime (spec 9.1.5). */
export const SCAN_TIMEOUT_MS = 60 * MINUTE_MS;

const BUILD_TIMEOUT_MS = 30 * MINUTE_MS;

const CALL_TIMEOUT_MS = 2 * MINUTE_MS;

/** How long a base snapshot lives, and how long its id is kept. */
const BASE_TTL_MS = 14 * 24 * 60 * MINUTE_MS;

/** The most bytes read of one output file. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

const VCPUS = 2;

const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : "");

const timeout = (ms: number) => ({ signal: AbortSignal.timeout(ms) });

/** A failure the runner did not name: the scan fails as `internal`, the cause goes to the log. */
const unexpected = (cause: unknown) =>
  new ScanRunnerError({ code: "internal", message: "The scan stopped unexpectedly.", cause });

/** One SDK or snapshot-store call. */
const call = <A>(run: () => PromiseLike<A>) => Effect.tryPromise({ try: run, catch: unexpected });

/** Stops a sandbox; a failed stop changes nothing (the sandbox's own timeout ends it). */
const stop = (sandbox: SandboxHandle) =>
  call(() => sandbox.stop(timeout(CALL_TIMEOUT_MS))).pipe(Effect.ignore);

/** The runner of a server without sandbox credentials. */
export const unavailableRunner: ScanRunner = {
  run: () =>
    Effect.fail(
      new ScanRunnerError({
        code: "scanner_unavailable",
        message: "Scans are not set up on this server: it has no sandbox credentials.",
      }),
    ),
};

export function createVercelRunner(config: VercelRunnerConfig): ScanRunner {
  const baseName = (base: ScanBase) =>
    scanBaseName({ sandboxRegion: config.region, base, rebuild: config.rebuild });

  /** Builds a base: its setup steps, then a snapshot (which stops the sandbox). */
  const buildBase = Effect.fnUntraced(function* (base: ScanBase) {
    const sandbox = yield* call(() =>
      config.sdk.create({
        runtime: SCAN_RUNTIME,
        resources: { vcpus: VCPUS },
        timeout: BUILD_TIMEOUT_MS,
        networkPolicy: { allow: SETUP_HOSTS[base] },
        persistent: false,
        ...timeout(CALL_TIMEOUT_MS),
      }),
    );

    const build = Effect.gen(function* () {
      for (const step of SCAN_SETUP[base]) {
        const result = yield* call(() =>
          sandbox.runCommand({
            cmd: "bash",
            args: ["-c", step.script],
            sudo: step.sudo,
            ...timeout(BUILD_TIMEOUT_MS),
          }),
        );

        if (result.exitCode !== 0) {
          return yield* new ScanRunnerError({
            code: "internal",
            message: `The scan base step "${step.name}" failed.`,
          });
        }
      }

      yield* call(() => sandbox.updateNetworkPolicy("deny-all", timeout(CALL_TIMEOUT_MS)));

      const { snapshotId } = yield* call(() =>
        sandbox.snapshot({ expiration: BASE_TTL_MS, ...timeout(BUILD_TIMEOUT_MS) }),
      );

      yield* call(() =>
        config.snapshots.set(baseName(base), snapshotId, Math.floor(BASE_TTL_MS / 1000) - 3600),
      );

      return snapshotId;
    });

    // The snapshot stops the sandbox; a failed build stops it here.
    return yield* build.pipe(Effect.tapError(() => stop(sandbox)));
  });

  const snapshotOf = Effect.fnUntraced(function* (base: ScanBase) {
    const known = yield* call(() => config.snapshots.get(baseName(base)));

    return known ?? (yield* buildBase(base));
  });

  /** Reads one output file, refusing one larger than the runner may read. */
  const readFile = Effect.fnUntraced(function* (sandbox: SandboxHandle, path: string) {
    const bytes = yield* call(() => sandbox.readFileToBuffer({ path }, timeout(CALL_TIMEOUT_MS)));

    if (bytes && bytes.byteLength > MAX_OUTPUT_BYTES) {
      return yield* new ScanRunnerError({
        code: "output_invalid",
        message: "The scan wrote more output than it may.",
      });
    }

    return bytes;
  });

  const scanIn = Effect.fnUntraced(function* (
    sandbox: SandboxHandle,
    scan: ScanRun,
    prepared: {
      readonly command: ReturnType<typeof scanCommand>;
      readonly env: ScanEnvironment;
      readonly remaining: number;
    },
  ) {
    const signal = AbortSignal.any([
      AbortSignal.timeout(Math.min(SCAN_TIMEOUT_MS, prepared.remaining) - MINUTE_MS),
      ...(scan.signal ? [scan.signal] : []),
    ]);

    yield* Effect.tryPromise({
      try: () =>
        sandbox.runCommand({
          cmd: prepared.command.cmd,
          args: [...prepared.command.args],
          env: prepared.env,
          signal,
        }),
      catch: (cause) =>
        signal.aborted
          ? new ScanRunnerError({ code: "timeout", message: "The scan ran out of time." })
          : unexpected(cause),
    });

    // After the scan the sandbox reaches no host; the worker reads what it wrote.
    yield* call(() => sandbox.updateNetworkPolicy("deny-all", timeout(CALL_TIMEOUT_MS)));

    if (!(yield* readFile(sandbox, SCAN_PATHS.done))) {
      return yield* new ScanRunnerError({
        code: "output_invalid",
        message: "The scan did not finish.",
      });
    }

    const output: RawScanOutput = {
      exitCode: Number.parseInt(text(yield* readFile(sandbox, SCAN_PATHS.exit)).trim() || "1", 10),
      coverageComplete: (yield* readFile(sandbox, SCAN_PATHS.coverage)) !== null,
      findings: text(yield* readFile(sandbox, SCAN_PATHS.findings)),
      passes: text(yield* readFile(sandbox, SCAN_PATHS.passes)),
      summary: text(yield* readFile(sandbox, SCAN_PATHS.summary)),
    };

    return output;
  });

  return {
    run: Effect.fnUntraced(function* (scan: ScanRun) {
      const remaining = scan.deadline.getTime() - (yield* Clock.currentTimeMillis);

      if (remaining <= MINUTE_MS) {
        return yield* new ScanRunnerError({
          code: "timeout",
          message: "The scan's credentials expire before it can run.",
        });
      }

      // The command, the network and the environment check the target before a sandbox starts.
      const prepared = yield* Effect.try({
        try: () => ({
          command: scanCommand(scan.target),
          network: scanNetwork(scan.target),
          env: scanEnvironment(scan.target, scan.credentials),
          remaining,
        }),
        catch: unexpected,
      });

      const snapshotId = yield* snapshotOf(scanBaseOf(scan.target));

      return yield* Effect.acquireUseRelease(
        call(() =>
          config.sdk.create({
            source: { type: "snapshot", snapshotId },
            resources: { vcpus: VCPUS },
            timeout: Math.min(SCAN_TIMEOUT_MS, remaining),
            networkPolicy: prepared.network,
            persistent: false,
            ...timeout(CALL_TIMEOUT_MS),
          }),
        ),
        (sandbox) => scanIn(sandbox, scan, prepared),
        stop,
      );
    }),
  };
}

/** The sandbox credentials and the base's region; all optional. */
const SandboxConfig = Config.all({
  token: Config.option(Config.Redacted("VERCEL_TOKEN")),
  teamId: Config.option(Config.NonEmptyString("VERCEL_TEAM_ID")),
  projectId: Config.option(Config.NonEmptyString("VERCEL_PROJECT_ID")),
  region: Config.String("SCAN_SANDBOX_REGION").pipe(Config.withDefault("iad1")),
  rebuild: Config.option(Config.NonEmptyString("SCAN_BASE_REBUILD")),
});

/**
 * The production runner: Vercel Sandbox with `VERCEL_TOKEN`, `VERCEL_TEAM_ID` and
 * `VERCEL_PROJECT_ID`, the base snapshot's id in Redis. Without them, `unavailableRunner`.
 */
export const vercelScanRunner = Effect.gen(function* () {
  const config = yield* SandboxConfig;
  const kv = yield* Kv;

  if (
    Option.isNone(config.token) ||
    Option.isNone(config.teamId) ||
    Option.isNone(config.projectId)
  ) {
    return unavailableRunner;
  }

  return createVercelRunner({
    sdk: vercelSandboxSdk({
      token: Redacted.value(config.token.value),
      teamId: config.teamId.value,
      projectId: config.projectId.value,
    }),
    snapshots: {
      get: (name) => kv.get(`scan:base:${name}`),
      set: (name, snapshotId, ttlSeconds) => kv.set(`scan:base:${name}`, snapshotId, ttlSeconds),
    },
    region: config.region,
    rebuild: Option.getOrUndefined(config.rebuild),
  });
});
