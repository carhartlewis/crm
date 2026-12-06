import { Effect, Option } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import type { CaptureRunInput, CaptureRunner, CaptureRunOutcome, PageJudge } from "../contracts.ts";
import { SandboxFailed } from "../errors.ts";
import { judgeObserved } from "../judge/page-judge.ts";
import { captureNetwork, type ObservedRun, observedOf, stateFile } from "./capture-outcome.ts";
import {
  AGENT_BROWSER_VERSION,
  BASE_HOSTS,
  BASE_SETUP,
  CAPTURE_SCRIPT,
  RUNNER_DIR,
  RUNNER_PATHS,
  RUNNER_RUNTIME,
} from "./capture-script.ts";

/**
 * The browser runner of scheduled captures (ADR 0058, spec 6). One Vercel Sandbox per capture,
 * started from a base snapshot with pinned agent-browser and Chrome. While it captures, the
 * sandbox reaches only the sign-in's sites and the sites their pages need (`reachableSites`), and
 * no host after. The cookies go into the sandbox as a file and never into a log or a command
 * line. The script in the sandbox can only open, wait, read and capture; it returns what it saw,
 * and the agent's judge decides whether that is a capture, a lost sign-in or a changed page
 * (ADR 0061).
 */

export type RunnerNetwork = "deny-all" | { readonly allow: readonly string[] };

type SandboxCall<A> = Effect.Effect<A, SandboxFailed>;

/**
 * The slice of `@vercel/sandbox` the runner uses (`sandbox-adapter.ts`); tests pass a fake.
 * Interrupting a call aborts it.
 */
export interface RunnerSandbox {
  readonly writeFiles: (
    files: readonly { readonly path: string; readonly content: Uint8Array }[],
  ) => SandboxCall<void>;
  readonly runCommand: (command: {
    readonly cmd: string;
    readonly args: readonly string[];
    readonly sudo?: boolean;
  }) => SandboxCall<{ readonly exitCode: number | null }>;
  readonly readFile: (path: string) => SandboxCall<Uint8Array | null>;
  readonly updateNetworkPolicy: (policy: RunnerNetwork) => SandboxCall<void>;
  readonly snapshot: (expirationMs: number) => SandboxCall<string>;
  readonly stop: () => SandboxCall<void>;
}

export interface RunnerSdk {
  readonly create: (params: {
    readonly runtime?: string;
    readonly snapshotId?: string;
    readonly timeoutMs: number;
    readonly network: RunnerNetwork;
  }) => SandboxCall<RunnerSandbox>;
}

export interface SandboxRunnerConfig {
  readonly sdk: RunnerSdk;
  /** The agent's judge of what each captured page shows (ADR 0061). */
  readonly judge: PageJudge;
  /** Where the base snapshot's id lives between runs (Redis). */
  readonly snapshots: {
    readonly get: (name: string) => Effect.Effect<string | null, StoreError>;
    readonly set: (
      name: string,
      snapshotId: string,
      ttlSeconds: number,
    ) => Effect.Effect<void, StoreError>;
  };
  readonly region: string;
}

const MINUTE_MS = 60_000;

/** A capture sandbox's lifetime. */
export const RUN_TIMEOUT_MS = 5 * MINUTE_MS;

const BUILD_TIMEOUT_MS = 20 * MINUTE_MS;

const BASE_TTL_MS = 14 * 24 * 60 * MINUTE_MS;

const MAX_PNG_BYTES = 20 * 1024 * 1024;

const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null);

const encode = (value: string) => new TextEncoder().encode(value);

const runnerUnavailable: CaptureRunOutcome = {
  ok: false,
  failure: "runner_unavailable",
  message: "The capture browser could not be set up.",
};

const browserStopped: ObservedRun = {
  ok: false,
  failure: "page_failed",
  message: "The capture browser stopped.",
};

/** Stops a sandbox; a sandbox that is already gone is stopped. */
const stopQuietly = (sandbox: RunnerSandbox) => Effect.ignore(sandbox.stop());

/**
 * Captures the page in a sandbox started from the base and reads what the browser saw; any
 * failure is a stopped browser.
 */
const capture = Effect.fnUntraced(
  function* (sandbox: RunnerSandbox, input: CaptureRunInput) {
    yield* sandbox.runCommand({ cmd: "mkdir", args: ["-p", RUNNER_DIR] });
    yield* sandbox.writeFiles([
      { path: RUNNER_PATHS.script, content: encode(CAPTURE_SCRIPT) },
      {
        path: RUNNER_PATHS.input,
        content: encode(
          JSON.stringify({
            url: input.url,
            expectText: input.expectText ?? null,
            fullPage: input.fullPage,
          }),
        ),
      },
      { path: RUNNER_PATHS.state, content: encode(stateFile(input.cookies)) },
    ]);

    yield* sandbox
      .runCommand({ cmd: "node", args: [RUNNER_PATHS.script] })
      .pipe(Effect.timeout(RUN_TIMEOUT_MS - MINUTE_MS));

    // After the capture the sandbox reaches no host; the API reads what it wrote.
    yield* sandbox.updateNetworkPolicy("deny-all");

    const png = yield* sandbox.readFile(RUNNER_PATHS.png);
    const result = yield* sandbox.readFile(RUNNER_PATHS.result);
    const stateOut = yield* sandbox.readFile(RUNNER_PATHS.stateOut);

    return observedOf(
      input,
      text(result),
      png && png.byteLength <= MAX_PNG_BYTES ? png : null,
      text(stateOut),
    );
  },
  Effect.catch(() => Effect.succeed(browserStopped)),
);

export function createSandboxCaptureRunner(config: SandboxRunnerConfig): CaptureRunner {
  const baseName = `browser-capture:${config.region}:${AGENT_BROWSER_VERSION}`;

  /** Installs the base in a fresh sandbox, snapshots it with no network, and keeps its id. */
  const buildBase = Effect.fnUntraced(function* () {
    const sandbox = yield* config.sdk.create({
      runtime: RUNNER_RUNTIME,
      timeoutMs: BUILD_TIMEOUT_MS,
      network: { allow: BASE_HOSTS },
    });

    return yield* Effect.gen(function* () {
      // Each step needs the one before.
      for (const step of BASE_SETUP) {
        const result = yield* sandbox
          .runCommand({ cmd: "bash", args: ["-c", step.script], sudo: step.sudo })
          .pipe(Effect.timeout(BUILD_TIMEOUT_MS));

        if (result.exitCode !== 0)
          return yield* new SandboxFailed({
            operation: `base step "${step.name}"`,
            cause: `The capture base step "${step.name}" failed.`,
          });
      }

      yield* sandbox.updateNetworkPolicy("deny-all");

      const snapshotId = yield* sandbox.snapshot(BASE_TTL_MS);

      yield* config.snapshots.set(baseName, snapshotId, Math.floor(BASE_TTL_MS / 1000) - 3600);

      return snapshotId;
    }).pipe(Effect.onError(() => stopQuietly(sandbox)));
  });

  const run = Effect.fn("CaptureRunner.run")(function* (input: CaptureRunInput) {
    const snapshotId = yield* config.snapshots.get(baseName).pipe(
      Effect.flatMap((stored) => (stored === null ? buildBase() : Effect.succeed(stored))),
      Effect.option,
    );

    if (Option.isNone(snapshotId)) return runnerUnavailable;

    // A sandbox that cannot start at all is an outage of the runner, not a failed page.
    const observed = yield* Effect.acquireUseRelease(
      config.sdk
        .create({
          snapshotId: snapshotId.value,
          timeoutMs: RUN_TIMEOUT_MS,
          network: captureNetwork(input.sites),
        })
        .pipe(Effect.orDie),
      (sandbox) => capture(sandbox, input),
      stopQuietly,
    );

    // The sandbox is gone before the agent judges: a slow verdict holds no browser.
    return observed.ok
      ? yield* judgeObserved(config.judge, input, observed.page, observed.ready)
      : observed;
  });

  return { run };
}

/** Without sandbox credentials every run fails the same way. */
export const unavailableCaptureRunner: CaptureRunner = {
  run: () =>
    Effect.succeed({
      ok: false,
      failure: "runner_unavailable",
      message: "Scheduled captures need sandbox credentials on this server.",
    }),
};

/** A runner for tests and dev: each run takes the next outcome and records its input. */
export function createFixtureCaptureRunner(outcomes: readonly CaptureRunOutcome[]) {
  const queue = [...outcomes];
  const runs: CaptureRunInput[] = [];

  return {
    runs,
    run: (input: CaptureRunInput) =>
      Effect.sync((): CaptureRunOutcome => {
        runs.push(input);

        return (
          queue.shift() ?? {
            ok: false,
            failure: "runner_unavailable",
            message: "The fixture runner has no outcome left.",
          }
        );
      }),
  } satisfies CaptureRunner & { readonly runs: CaptureRunInput[] };
}
