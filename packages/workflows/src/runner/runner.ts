// oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-returns, anti-slop/no-known-value-widening, eslint/no-await-in-loop -- this file runs a member's step code: its module, its return value and what it passes to the SDK are untyped input, checked here; write retries wait between tries on purpose.
/*
 * Runs one code step of a workflow inside the eve sandbox. The engine writes it outside the
 * workflow's files (/opt/comp/runner.ts), where no package resolves, so it imports only node:
 * modules and ./constants.ts, which the generator inlines into RUNNER_SOURCE.
 *
 *   bun runner.ts [<step module>] <in.json> <out.json>
 *
 * in.json holds `{ code?, inputs, grants, token, apiUrl, preview }` (see RunnerInput). The runner
 * reads it and deletes it before it loads the step's code. The step's default export is called
 * with `{ inputs, comp }`. Every `comp.tools` and `comp.apps` call goes to
 * POST <apiUrl>/api/agent/workflows/step-tool with the token, and the gateway checks the grants
 * and, in a preview, answers writes with a stub. The envelope (see RunnerEnvelope) goes to
 * out.json, written once through a temporary name. Exit 0: ok, wait or skip. Exit 1: error.
 * Exit 2: bad arguments, or out.json could not be written.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { format } from "node:util";
import {
  DEFAULT_RETRY_WAITS_MS,
  ERROR_LINE_LIMIT,
  MAX_LOG_BYTES,
  MAX_OUTPUT_BYTES,
  MAX_WAIT_MS,
  NEVER_RETRY_CODES,
  OUTCOME_UNKNOWN_CODE,
  OUTCOME_UNKNOWN_MESSAGE,
  PREVIEW_HEADER,
  RUNNER_EMITTABLE_EVENTS,
  STEP_TOOL_PATH,
  TOOL_CALL_TIMEOUT_MS,
  type EmittedEvent,
  type RunnerEnvelope,
  type RunnerErrorCode,
  type RunnerJson,
  type RunnerGrant,
  type WouldDo,
} from "./constants.ts";

/** A failed SDK call: a fixed code and a sentence. Step code can read `error.code`. */
class CompError extends Error {
  override name = "CompError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** A failure the runner reports with a fixed code. */
class RunFailure extends Error {
  constructor(
    readonly code: RunnerErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** What `comp.wait` returns; the step must return it. */
class WaitRequest {
  constructor(readonly wait: { for?: string | number; until?: string; state?: unknown }) {}
}

/** What `comp.skip` returns; the step must return it. */
class SkipRequest {
  constructor(readonly reason: string) {}
}

const CONSOLE_METHODS = ["log", "info", "debug", "warn", "error", "trace", "dir", "table"] as const;

const UNCERTAIN_STATUSES = new Set([500, 502, 503, 504]);

const DURATION = /^([1-9][0-9]{0,5})(s|m|h|d)$/;

const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** The head of the step's output: the first MAX_LOG_BYTES bytes, cut on a character boundary. */
function makeLog() {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let truncated = false;

  return {
    write(chunk: Uint8Array) {
      const room = MAX_LOG_BYTES - kept;

      if (room <= 0) {
        if (chunk.byteLength > 0) truncated = true;

        return;
      }

      if (chunk.byteLength <= room) {
        chunks.push(chunk);
        kept += chunk.byteLength;

        return;
      }

      let end = room;

      // Cut before a UTF-8 continuation byte so no character is split.
      while (end > 0 && ((chunk[end] ?? 0) & 0xc0) === 0x80) end -= 1;

      chunks.push(chunk.subarray(0, end));
      kept = MAX_LOG_BYTES;
      truncated = true;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
    truncated: () => truncated,
  };
}

type Log = ReturnType<typeof makeLog>;

function toBytes(chunk: unknown, encoding: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;

  return Buffer.from(
    String(chunk),
    typeof encoding === "string" && Buffer.isEncoding(encoding) ? encoding : "utf8",
  );
}

/** Sends console.* and process.stdout/stderr writes to the log. */
function captureOutput(log: Log) {
  for (const method of CONSOLE_METHODS)
    console[method] = (...args: unknown[]) => {
      log.write(Buffer.from(`${format(...args)}\n`));
    };

  for (const stream of [process.stdout, process.stderr]) {
    // SAFETY: the replacement accepts every overload of write and returns true like it.
    stream.write = ((chunk: unknown, encoding?: unknown, done?: unknown) => {
      log.write(toBytes(chunk, encoding));

      const callback = typeof encoding === "function" ? encoding : done;

      if (typeof callback === "function") queueMicrotask(() => callback());

      return true;
    }) as typeof stream.write;
  }
}

/** The first line of what was thrown, cut at ERROR_LINE_LIMIT characters. */
function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = (text.split("\n")[0] ?? "").trim();

  return [...line].slice(0, ERROR_LINE_LIMIT).join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The runtime's fetch and timeout signal, kept before the step's code loads. Step code can replace
 * the globals, but the SDK never calls a replacement, so the token goes only to the API.
 */
const sendRequest = globalThis.fetch.bind(globalThis);
const timeoutSignal = AbortSignal.timeout.bind(AbortSignal);

type Input = {
  code: string | undefined;
  inputs: Record<string, unknown>;
  grants: RunnerGrant[];
  token: string | null;
  apiUrl: string | null;
  preview: boolean;
  retryWaitsMs: number[];
};

function grantsOf(value: unknown): RunnerGrant[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((grant): RunnerGrant[] => {
    if (!isRecord(grant)) return [];

    if (grant.kind === "comp" && typeof grant.tool === "string")
      return [{ kind: "comp", tool: grant.tool, write: grant.write !== false }];

    if (
      grant.kind === "app" &&
      typeof grant.connectionId === "string" &&
      (grant.access === "read" || grant.access === "write")
    )
      return [{ kind: "app", connectionId: grant.connectionId, access: grant.access }];

    return [];
  });
}

function waitsOf(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > 5) return DEFAULT_RETRY_WAITS_MS;

  return value.every((wait) => typeof wait === "number" && wait >= 0 && wait <= 60_000)
    ? value
    : DEFAULT_RETRY_WAITS_MS;
}

/** The step's input, read from in.json, which is deleted at once, whatever happens. */
function takeInput(path: string): Input {
  let text: string;

  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new RunFailure("bad_input", "The step's input could not be read.");
  } finally {
    rmSync(path, { force: true });
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RunFailure("bad_input", "The step's input is not JSON.");
  }

  if (!isRecord(parsed)) throw new RunFailure("bad_input", "The step's input is not an object.");

  return {
    code: typeof parsed.code === "string" ? parsed.code : undefined,
    inputs: isRecord(parsed.inputs) ? parsed.inputs : {},
    grants: grantsOf(parsed.grants),
    token: typeof parsed.token === "string" && parsed.token ? parsed.token : null,
    apiUrl:
      typeof parsed.apiUrl === "string" && parsed.apiUrl ? parsed.apiUrl.replace(/\/+$/, "") : null,
    preview: parsed.preview === true,
    retryWaitsMs: waitsOf(parsed.retryWaitsMs),
  };
}

/**
 * Bun passes a network error through as the throw's `cause`, with its `code`. A connection that
 * never opened never sent the write, so it is safe to report as `unavailable`.
 */
function neverSent(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  return [error, error.cause].some(
    (entry) =>
      isRecord(entry) &&
      typeof entry.code === "string" &&
      ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ConnectionRefused"].includes(entry.code),
  );
}

async function parseAnswer(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * A write whose answer is uncertain (a 5xx, or a fetch that threw after sending) is sent again,
 * the same request with the same `seq`, which the API replays safely, after each wait. After the
 * last try it throws `outcome_unknown`: the change may have happened, so nothing repeats it
 * blindly. Ported from comp-neo's `writeWithRetries`.
 */
async function writeWithRetries(
  send: () => Promise<Response>,
  waits: readonly number[],
): Promise<{ response: Response; parsed: unknown }> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response | null = null;

    try {
      response = await send();
    } catch (error) {
      if (neverSent(error)) throw new CompError("unavailable", "Comp AI could not be reached.");
    }

    if (response && !UNCERTAIN_STATUSES.has(response.status))
      return { response, parsed: await parseAnswer(response) };

    const wait = waits[attempt];

    if (wait === undefined) break;

    await sleep(wait);
  }

  throw new CompError(OUTCOME_UNKNOWN_CODE, OUTCOME_UNKNOWN_MESSAGE);
}

function durationMs(value: string | number): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;

  const match = DURATION.exec(value.trim());

  return match ? Number(match[1]) * (UNIT_MS[match[2] ?? ""] ?? 0) : null;
}

/** Calls `fn` up to `attempts` times, waiting `backoff` ms, then twice as long, between tries. */
async function retry<T>(
  fn: () => Promise<T> | T,
  options: { attempts?: number; backoff?: number } = {},
): Promise<T> {
  const attempts = Math.min(Math.max(Math.trunc(options.attempts ?? 3), 1), 10);
  const backoff = Math.min(Math.max(options.backoff ?? 1_000, 0), 60_000);

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      const final =
        attempt >= attempts ||
        (error instanceof CompError && NEVER_RETRY_CODES.includes(error.code));

      if (final) throw error;

      await sleep(backoff * 2 ** (attempt - 1));
    }
  }
}

/** An object whose every property is a tool function; `then` stays undefined so it is not a promise. */
function toolbox(make: (name: string) => (given?: unknown) => Promise<unknown>) {
  return new Proxy(
    {},
    {
      get: (_target, name) =>
        typeof name === "string" && name !== "then" ? make(name) : undefined,
    },
  );
}

function skip(reason?: string) {
  return new SkipRequest([...String(reason ?? "")].slice(0, ERROR_LINE_LIMIT).join(""));
}

function stepLog(...args: unknown[]) {
  console.log(...args);
}

// Eve carries local gateway calls on the command streams while sandbox egress stays closed.
const gatewayWrite = process.stdout.write.bind(process.stdout);
const localGateway = process.env["COMP_STEP_STDIO"] === "1";

function stdioGateway() {
  const replies = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  let tail = Promise.resolve();

  return (body: string) => {
    const call = tail.then(async () => {
      gatewayWrite(body + "\n");
      const reply = await replies.next();

      if (reply.done) throw new Error("The local step gateway closed.");

      const [status, text]: [number, string] = JSON.parse(reply.value);

      return new Response(text, { status });
    });

    tail = call.then(
      () => undefined,
      () => undefined,
    );

    return call;
  };
}

function buildComp(input: Input, wouldDo: WouldDo[], emits: EmittedEvent[]) {
  let seq = 0;
  const relay = localGateway ? stdioGateway() : null;

  // Made once, before the step's code runs, so that code cannot change how the token is sent.
  const authorization = `Bearer ${input.token ?? ""}`;

  const base: Record<string, string> = { authorization, "content-type": "application/json" };

  const headers: Readonly<Record<string, string>> = Object.freeze(
    input.preview ? { ...base, [PREVIEW_HEADER]: "1" } : base,
  );

  const url = `${input.apiUrl ?? ""}${STEP_TOOL_PATH}`;

  const call = async (
    tool: string,
    connectionId: string | undefined,
    write: boolean,
    given: unknown,
  ) => {
    if (!input.apiUrl || !input.token)
      throw new CompError("unavailable", "This step cannot reach Comp AI.");

    seq += 1;

    const request: Record<string, unknown> = { tool, input: given ?? {}, seq };

    if (connectionId !== undefined) request.connectionId = connectionId;

    const body = JSON.stringify(request);

    const send = () =>
      relay
        ? relay(body)
        : sendRequest(url, {
            method: "POST",
            headers,
            body,
            signal: timeoutSignal(TOOL_CALL_TIMEOUT_MS),
          });

    let response: Response;
    let parsed: unknown;

    if (write) {
      ({ response, parsed } = await writeWithRetries(send, input.retryWaitsMs));
    } else {
      try {
        response = await send();
      } catch {
        throw new CompError("unavailable", "Comp AI could not be reached.");
      }

      parsed = await parseAnswer(response);
    }

    if (!isRecord(parsed))
      throw new CompError("unavailable", `Comp AI answered ${response.status} without a result.`);

    if (parsed.ok !== true) {
      const code = typeof parsed.code === "string" ? parsed.code : "refused";

      throw new CompError(
        code,
        code === OUTCOME_UNKNOWN_CODE
          ? OUTCOME_UNKNOWN_MESSAGE
          : typeof parsed.error === "string"
            ? parsed.error
            : `Comp AI refused the call (${code}).`,
      );
    }

    if (parsed.preview === "would_do") {
      const entry: WouldDo = { tool, input: toJson(given ?? {}, "tool input") };

      if (connectionId !== undefined) entry.connectionId = connectionId;

      if (typeof parsed.summary === "string") entry.summary = parsed.summary;

      wouldDo.push(entry);

      return "output" in parsed ? parsed.output : { preview: true };
    }

    return parsed.output ?? null;
  };

  const tools = toolbox((name) => async (given) => {
    const grant = input.grants.find((entry) => entry.kind === "comp" && entry.tool === name);

    if (!grant || grant.kind !== "comp")
      throw new CompError("not_granted", `This step has no grant for comp.tools.${name}.`);

    return call(name, undefined, grant.write !== false, given);
  });

  const apps = (connectionId: string) =>
    toolbox((name) => async (given) => {
      const grant = input.grants.find(
        (entry) => entry.kind === "app" && entry.connectionId === connectionId,
      );

      if (!grant || grant.kind !== "app")
        throw new CompError(
          "not_granted",
          `This step has no grant for the connection ${connectionId}.`,
        );

      return call(name, connectionId, grant.access === "write", given);
    });

  const wait = (options: { for?: string | number; until?: string | Date; state?: unknown }) => {
    if (!isRecord(options) || (options.for === undefined && options.until === undefined))
      throw new CompError("bad_wait", 'comp.wait needs `for` (such as "3d") or `until` (a time).');

    const request: { for?: string | number; until?: string; state?: unknown } = {};
    const now = Date.now();

    if (options.for !== undefined) {
      const ms =
        typeof options.for === "string" || typeof options.for === "number"
          ? durationMs(options.for)
          : null;

      if (ms === null) throw new CompError("bad_wait", "Write `for` as 30m, 2h or 3d.");

      if (ms > MAX_WAIT_MS) throw new CompError("bad_wait", "A wait can be 30 days at most.");

      request.for = options.for;
    }

    if (options.until !== undefined) {
      const at =
        options.until instanceof Date ? options.until.getTime() : Date.parse(String(options.until));

      if (!Number.isFinite(at)) throw new CompError("bad_wait", "Write `until` as an ISO time.");

      if (at - now > MAX_WAIT_MS) throw new CompError("bad_wait", "A wait can be 30 days at most.");

      request.until = new Date(at).toISOString();
    }

    if (options.state !== undefined) request.state = options.state;

    return new WaitRequest(request);
  };

  const emit = (type: string, subjectId: string) => {
    if (!RUNNER_EMITTABLE_EVENTS.includes(type))
      throw new CompError("bad_emit", `A step cannot emit ${String(type)}.`);

    if (typeof subjectId !== "string" || subjectId === "")
      throw new CompError("bad_emit", "comp.emit needs the subject's ID.");

    emits.push({ type, subjectId });
  };

  return Object.freeze({ tools, apps, retry, wait, skip, emit, log: stepLog, CompError });
}

/** The value as plain JSON (what JSON.stringify keeps), or a failure when it is not JSON or too big. */
function toJson(value: unknown, what: string): RunnerJson {
  let text: string | undefined;

  try {
    text = JSON.stringify(value);
  } catch (error) {
    throw new RunFailure(
      "bad_output",
      `The ${what} cannot be written as JSON: ${firstLine(error)}`,
    );
  }

  const bytes = Buffer.byteLength(text ?? "null");

  if (bytes > MAX_OUTPUT_BYTES)
    throw new RunFailure(
      "too_large",
      `The ${what} is ${bytes} bytes; the limit is ${MAX_OUTPUT_BYTES} (256 KB).`,
    );

  const json: RunnerJson = JSON.parse(text ?? "null");

  return json;
}

type Body = Omit<RunnerEnvelope, "wouldDo" | "emits" | "log" | "logTruncated">;

/** Runs the step and returns the envelope's body. */
async function collect(
  entry: string | undefined,
  input: Input,
  wouldDo: WouldDo[],
  emits: EmittedEvent[],
): Promise<Body> {
  const path = entry ?? input.code;

  if (!path) throw new RunFailure("bad_input", "The step's module was not named.");

  let loaded: { default?: unknown };

  try {
    loaded = await import(resolve(path));
  } catch (error) {
    throw new RunFailure("threw", `The step's code failed to load: ${firstLine(error)}`);
  }

  if (typeof loaded.default !== "function")
    throw new RunFailure("bad_export", "The step must default-export a function.");

  let returned: unknown;

  try {
    returned = await loaded.default({
      inputs: input.inputs,
      comp: buildComp(input, wouldDo, emits),
    });
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));

    return {
      kind: "error",
      error: firstLine(error),
      code: error instanceof CompError ? error.code : "threw",
    };
  }

  if (returned instanceof SkipRequest) return { kind: "skip", reason: returned.reason };

  if (returned instanceof WaitRequest) {
    const { state, ...when } = returned.wait;

    return {
      kind: "wait",
      wait: state === undefined ? when : { ...when, state: toJson(state, "wait state") },
    };
  }

  const output = returned === undefined ? null : returned;

  return { kind: "ok", output: toJson(output, "output") };
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 2 || args.length > 3) {
    process.stderr.write("Usage: bun runner.ts [<step module>] <in.json> <out.json>\n");
    process.exit(2);
  }

  const [entry, inFile, outFile] = args.length === 3 ? args : [undefined, args[0], args[1]];

  if (!inFile || !outFile) process.exit(2);

  const out = resolve(outFile);

  mkdirSync(dirname(out), { recursive: true });
  // A file left by an earlier step must never pass for this step's result.
  rmSync(out, { force: true });

  const log = makeLog();
  const wouldDo: WouldDo[] = [];
  const emits: EmittedEvent[] = [];
  let finished = false;

  const finish = (body: Body) => {
    if (finished) return;

    finished = true;

    const envelope: RunnerEnvelope = {
      ...body,
      wouldDo,
      emits: body.kind === "error" ? [] : emits,
      log: log.text(),
      logTruncated: log.truncated(),
    };

    const temporary = `${out}.${process.pid}.tmp`;

    writeFileSync(temporary, JSON.stringify(envelope));
    renameSync(temporary, out);
  };

  const failWith = (error: unknown) =>
    finish({
      kind: "error",
      error: firstLine(error),
      code: error instanceof RunFailure || error instanceof CompError ? error.code : "threw",
    });

  process.on("uncaughtException", (error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    failWith(error);
    process.exit(1);
  });
  process.on("unhandledRejection", (error) => {
    console.error(`Unhandled rejection: ${error instanceof Error ? error.message : String(error)}`);
  });
  process.on("exit", () => {
    if (finished) return;

    failWith(new RunFailure("threw", "The step exited before it returned."));
    process.exitCode = 1;
  });

  let input: Input;

  try {
    input = takeInput(resolve(inFile));
  } catch (error) {
    failWith(error);
    process.exit(1);
  }

  captureOutput(log);

  let status = 0;

  try {
    const body = await collect(entry, input, wouldDo, emits);

    status = body.kind === "error" ? 1 : 0;
    finish(body);
  } catch (error) {
    failWith(error);
    status = 1;
  }

  process.exit(finished ? status : 2);
}

if (import.meta.main) await main();
