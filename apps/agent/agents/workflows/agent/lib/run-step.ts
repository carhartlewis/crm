import type { SandboxSession } from "eve/sandbox";
import { needsLocalGateway, runWithLocalGateway } from "./local-step-gateway.ts";
import { z } from "zod";

/**
 * Runs one code step in the sandbox (spec 5.2). The engine sends the step's code and inputs;
 * this writes the runner and the step file, runs `bun` with no model, and returns what the
 * runner wrote to its output file. The sandbox, the runner source and the clock come in from
 * the caller, so tests run it against a fake sandbox.
 */

/** The `-k` grace period: `timeout` sends KILL this many seconds after TERM. */
const KILL_AFTER_SECONDS = 5;

/** Where the prepared template keeps the runner, and where each step's files go. */
export const RUNNER_PATH = "/opt/comp/runner.ts";
export const WORK_ROOT = "/work";

/** A code step's time limit (spec 5.3). */
export const STEP_TIMEOUT_SECONDS = 5 * 60;

/**
 * The longest a whole steps-route call may take, from the request's arrival to the reply.
 * Deployed, the route is an ordinary eve function, and Vercel stops it at 300 s (its default
 * duration; eve gives a long one only to its queue functions). A stopped function answers 504
 * while the step's process goes on in the keyed sandbox, so a retry would run it twice. The step
 * gets what is left of this budget after the sandbox is set up, up to {@link STEP_TIMEOUT_SECONDS},
 * so `timeout` always stops it, and reports it, before the platform cuts the request.
 */
export const CALL_BUDGET_MS = 290_000;

/** What the call needs after the step's process ends: read the result, clean up and reply. */
const AFTER_STEP_MS = 8_000;

/** How long past `timeout`'s own KILL the sandbox call waits before it gives up. */
const SIGNAL_MARGIN_SECONDS = 2;

/** A step needs at least this long, or it is not started (nothing ran, so a retry is safe). */
const MIN_STEP_SECONDS = 10;

/** The log tail the engine keeps (spec 4.2): the first 8 KB. */
export const LOG_LIMIT_BYTES = 8 * 1024;

/** The largest step file the route accepts. */
const CODE_LIMIT = 256 * 1024;

/** A run or node key becomes a path segment, so it holds only safe characters. */
const pathKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** The fields that name one execution of a step: its run, its node and, for `each`, its item. */
export const stepKeyFields = z.object({
  runId: pathKey,
  nodeKey: pathKey,
  /**
   * An `each` step's item (spec 4.4). Items of one step run at the same time, so each item gets
   * its own session, sandbox and folder.
   */
  itemIndex: z.int().min(0).max(100_000).optional(),
});

export type StepKey = z.infer<typeof stepKeyFields>;

/**
 * The `invokeTool` key of one execution: a retry or a resume of the same step (or item) reuses
 * its sandbox, and parallel steps and items never share one.
 */
export function stepSessionKey({ runId, nodeKey, itemIndex }: StepKey) {
  return itemIndex === undefined ? `${runId}:${nodeKey}` : `${runId}:${nodeKey}:${itemIndex}`;
}

export const runStepInput = stepKeyFields.extend({
  /** A preview run: the gateway answers writes with stubs and records them as would-do. */
  preview: z.boolean(),
  /** The step's TypeScript source, default-exporting `({ inputs, comp }) => outputs`. */
  code: z.string().min(1).max(CODE_LIMIT),
  inputs: z.record(z.string(), z.unknown()),
  /** The tools the step may call; the gateway enforces them, the runner only builds `comp`. */
  grants: z.array(z.unknown()),
  /**
   * When the steps route got the request, in epoch milliseconds. The route sets it (any value the
   * caller sent is replaced), so the step's limit counts the time the sandbox took to start.
   */
  receivedAt: z.number().int().nonnegative().optional(),
  /** The run-scoped `comp1.` token. The runner deletes its input file before the step loads. */
  token: z.string().min(1),
  /** The Comp AI API origin; the sandbox may reach this host and no other. */
  apiUrl: z.url({ protocol: /^https?$/ }),
});

export type RunStepInput = z.infer<typeof runStepInput>;

/**
 * What the runner writes to its output file: ok, error, wait or skip, with the would-do lines.
 * `@comp/workflows/runner` owns its shape; here it is only JSON, passed on to the engine.
 */
const runnerEnvelope = z.json();

export type RunnerEnvelope = z.infer<typeof runnerEnvelope>;

export interface RunStepOutput {
  /** The runner's envelope, or null if it wrote none or wrote something that is not JSON. */
  readonly envelope: RunnerEnvelope | null;
  readonly exitCode: number;
  /** True when the step passed its time limit and was stopped. */
  readonly timedOut: boolean;
  /** The step's console output, the first {@link LOG_LIMIT_BYTES}. */
  readonly log: string;
}

/** The part of eve's sandbox handle a step run uses. */
export interface StepSandbox extends Pick<SandboxSession, "spawn"> {
  run(options: {
    command: string;
    workingDirectory?: string;
    signal?: AbortSignal;
  }): PromiseLike<{ exitCode: number; stdout: string; stderr: string }>;
  writeTextFile(options: { path: string; content: string }): PromiseLike<void>;
  readTextFile(options: { path: string }): PromiseLike<string | null>;
  removePath(options: { path: string; force?: boolean }): Promise<void>;
  setNetworkPolicy(policy: ReturnType<typeof stepNetworkPolicy> | "deny-all"): PromiseLike<void>;
}

export interface RunStepOptions {
  readonly useStdioGateway?: boolean;
  /** The clock, in milliseconds; tests pass their own. */
  readonly now?: () => number;
  /** The call's budget; {@link CALL_BUDGET_MS} unless a test passes its own. */
  readonly callBudgetMs?: number;
}

/**
 * The step's limit in seconds: what is left of the call's budget once `timeout`'s KILL grace, the
 * sandbox call's margin and the work after the step are kept back, up to the spec's 5 minutes.
 */
export function stepLimitSeconds(elapsedMs: number, callBudgetMs = CALL_BUDGET_MS) {
  const reserved = (KILL_AFTER_SECONDS + SIGNAL_MARGIN_SECONDS) * 1000 + AFTER_STEP_MS;

  return Math.min(STEP_TIMEOUT_SECONDS, Math.floor((callBudgetMs - elapsedMs - reserved) / 1000));
}

/** The network policy for a step's sandbox: the API host, and nothing else. */
export function stepNetworkPolicy(apiUrl: string) {
  return { allow: { [new URL(apiUrl).hostname]: [] } } as const;
}

/** The first `limit` bytes of `text`, with a note when it was cut. */
export function headOfLog(text: string, limit = LOG_LIMIT_BYTES) {
  const bytes = new TextEncoder().encode(text);

  if (bytes.length <= limit) return text;

  // `fatal: false` drops a character cut in half at the end instead of throwing.
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, limit));

  return `${head.replace(/�$/, "")}\n… (log cut at ${limit} bytes)`;
}

/** The runner's output file, or null when it is missing or not JSON. */
export function parseEnvelope(text: string | null): RunnerEnvelope | null {
  if (text === null) return null;

  try {
    const parsed = runnerEnvelope.safeParse(JSON.parse(text));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Paths of one step's files, under its own directory. Each item of an `each` step has its own
 * keyed sandbox, so the node key alone names the folder.
 */
export function stepPaths(nodeKey: string) {
  const dir = `${WORK_ROOT}/${nodeKey}`;

  return { dir, step: `${dir}/${nodeKey}.ts`, input: `${dir}/in.json`, output: `${dir}/out.json` };
}

/** `timeout` exits with 124 when TERM stopped the command at the limit. */
const TIMEOUT_EXIT = 124;

/** When the command ignored TERM, the KILL after `-k` also stops `timeout`: 128 + 9. */
const KILLED_EXIT = 137;

/**
 * True when the step passed its time limit. A 137 before the limit is a kill for another reason
 * (out of memory), not a timeout.
 */
export function stoppedAtLimit(
  exitCode: number,
  elapsedMs: number,
  limitSeconds = STEP_TIMEOUT_SECONDS,
) {
  if (exitCode === TIMEOUT_EXIT) return true;

  return exitCode === KILLED_EXIT && elapsedMs >= limitSeconds * 1000;
}

export async function runStep(
  sandbox: StepSandbox,
  input: RunStepInput,
  runnerSource: string,
  { now = Date.now, callBudgetMs = CALL_BUDGET_MS, useStdioGateway = false }: RunStepOptions = {},
): Promise<RunStepOutput> {
  const receivedAt = input.receivedAt ?? now();
  const paths = stepPaths(input.nodeKey);

  // Before any step code runs: the sandbox reaches the API and nothing else (spec 5.2). The
  // template opens with `deny-all`, so a failure here leaves the sandbox closed.
  const local = useStdioGateway || needsLocalGateway(input.apiUrl);

  await sandbox.setNetworkPolicy(local ? "deny-all" : stepNetworkPolicy(input.apiUrl));

  // The prepared template makes these folders. A sandbox made without it (a new template that
  // failed to prepare) gets them here; `install -d` changes nothing when they exist.
  const folders = await sandbox.run({
    command: `sudo install -d -o "$(id -u)" /opt/comp ${WORK_ROOT}`,
  });

  if (folders.exitCode !== 0) {
    throw new Error(`The step folders could not be made: ${folders.stderr || folders.stdout}`);
  }

  await sandbox.removePath({ path: paths.output, force: true });

  // The runner is written each time, so a sandbox from an older template runs this release's.
  await sandbox.writeTextFile({ path: RUNNER_PATH, content: runnerSource });
  await sandbox.writeTextFile({ path: paths.step, content: input.code });
  await sandbox.writeTextFile({
    path: paths.input,
    content: JSON.stringify({
      runId: input.runId,
      nodeKey: input.nodeKey,
      preview: input.preview,
      inputs: input.inputs,
      grants: input.grants,
      // The local relay supplies the real step token outside the sandbox.
      token: local ? "local-gateway" : input.token,
      apiUrl: input.apiUrl,
    }),
  });

  try {
    const started = now();
    const limit = stepLimitSeconds(started - receivedAt, callBudgetMs);

    // The sandbox took nearly the whole call to start: fail before any step code runs, so the
    // engine's retry (it reads a failed call as "nothing ran") cannot run the step twice.
    if (limit < MIN_STEP_SECONDS) {
      throw new Error("The sandbox took too long to start; the step did not run.");
    }

    const command = {
      command: `timeout -k ${KILL_AFTER_SECONDS} ${limit} bun ${RUNNER_PATH} ${paths.step} ${paths.input} ${paths.output}`,
      workingDirectory: paths.dir,
      // A little past the command's own limit, so `timeout` reports it first.
      signal: AbortSignal.timeout((limit + KILL_AFTER_SECONDS + SIGNAL_MARGIN_SECONDS) * 1000),
    };

    const result = local
      ? await runWithLocalGateway(sandbox, command, input)
      : await sandbox.run(command);

    const envelope = parseEnvelope(await sandbox.readTextFile({ path: paths.output }));

    return {
      envelope,
      exitCode: result.exitCode,
      timedOut: stoppedAtLimit(result.exitCode, now() - started, limit),
      log: headOfLog(result.stdout + result.stderr),
    };
  } finally {
    // The runner deletes the token file before the step loads; this covers a runner that failed
    // to start. A keyed sandbox lives on for retries, so the token must not stay in it.
    await sandbox.removePath({ path: paths.input, force: true });
    // The keyed sandbox lives on for a day. Close it again, so a process the step left behind
    // cannot reach the API after the step ends. A failure here must not hide the step's result:
    // the next call sets the policy again before any code runs.
    await Promise.resolve(sandbox.setNetworkPolicy("deny-all")).catch(() => undefined);
  }
}
