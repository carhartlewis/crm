/*
 * The runner's constants and the shapes it reads and writes. `runner.ts` imports this file, and
 * the generator inlines it into the runner source, so it must import nothing.
 */

/** The most the step's output (or a wait's state) may weigh as JSON, in bytes. */
export const MAX_OUTPUT_BYTES = 256 * 1024;

/** The most of the step's console output the envelope keeps (the head), in bytes. */
export const MAX_LOG_BYTES = 8 * 1024;

/** The longest error line a step keeps, in characters. */
export const ERROR_LINE_LIMIT = 300;

/** The longest a `comp.wait` may wait. */
export const MAX_WAIT_MS = 30 * 86_400_000;

/** The API route every SDK tool call goes to, under the `apiUrl` the engine passes. */
export const STEP_TOOL_PATH = "/api/agent/workflows/step-tool";

/** Sent with every call in a preview. The token's claim is what the gateway enforces. */
export const PREVIEW_HEADER = "x-comp-preview";

/** How long one tool call may take. */
export const TOOL_CALL_TIMEOUT_MS = 30_000;

/**
 * The code a write fails with after its last try, when no answer came: Comp AI may or may not have
 * made the change. The run view and the agent read it and never repeat the write blindly.
 */
export const OUTCOME_UNKNOWN_CODE = "outcome_unknown";

export const OUTCOME_UNKNOWN_MESSAGE =
  "Comp AI may or may not have made this change. Check it before you run the workflow again.";

/** Waits before the second, third and fourth try of a write. */
export const DEFAULT_RETRY_WAITS_MS = [1_000, 3_000, 9_000];

/** Codes that `comp.retry` never retries: repeating them cannot help, or may do harm. */
export const NEVER_RETRY_CODES = [OUTCOME_UNKNOWN_CODE, "not_granted", "bad_wait", "bad_emit"];

/** The events step code may emit. The same list as `EMITTABLE_EVENTS` in `events.ts`. */
export const RUNNER_EMITTABLE_EVENTS = [
  "company.researched",
  "contact.researched",
  "deal.researched",
  "field.filled",
];

/** JSON, as in.json and out.json carry it. */
export type RunnerJson =
  | string
  | number
  | boolean
  | null
  | RunnerJson[]
  | { [key: string]: RunnerJson };

/** A tool grant as the engine passes it to the runner. `write` comes from the tool's annotation. */
export type RunnerGrant =
  | { kind: "comp"; tool: string; write?: boolean }
  | { kind: "app"; connectionId: string; access: "read" | "write" };

/** What the engine writes to in.json. The runner deletes the file before it loads the step code. */
export type RunnerInput = {
  /** The step module's path, when the command line does not name it. */
  code?: string;
  inputs: { [port: string]: RunnerJson };
  grants: RunnerGrant[];
  /** The `comp1.` token for this run and step. */
  token: string;
  /** The API origin, such as https://comp.example.com. */
  apiUrl: string;
  preview: boolean;
  /** Waits between write tries; tests set short ones. Default 1 s, 3 s, 9 s. */
  retryWaitsMs?: number[];
};

/** The body of POST {apiUrl}/api/agent/workflows/step-tool. */
export type StepToolRequest = {
  /** A `comp__` tool without its prefix (`get_company`), or a connected app's tool. */
  tool: string;
  /** Set for a connected app's tool. */
  connectionId?: string;
  input: RunnerJson;
  /** The call's number in this step, from 1. A retried write sends the same number again. */
  seq: number;
};

/** What the step-tool route answers. */
export type StepToolResponse =
  | { ok: true; output: RunnerJson }
  | { ok: true; preview: "would_do"; summary?: string; output?: RunnerJson }
  | { ok: false; error: string; code: string };

/** A write a preview recorded and did not make. */
export type WouldDo = {
  tool: string;
  connectionId?: string;
  input: RunnerJson;
  summary?: string;
};

/** An event the step asked for with `comp.emit`. The engine records it when the step succeeds. */
export type EmittedEvent = { type: string; subjectId: string };

export type RunnerErrorCode =
  | "bad_input"
  | "bad_export"
  | "threw"
  | "too_large"
  | "bad_output"
  | "bad_wait"
  | "bad_emit"
  | "not_granted"
  | "unavailable"
  | typeof OUTCOME_UNKNOWN_CODE
  | (string & {});

/** What the runner writes to out.json. */
export type RunnerEnvelope = {
  kind: "ok" | "error" | "wait" | "skip";
  /** `ok`: what the step returned (null for nothing). */
  output?: RunnerJson;
  /** `error`: the first line of what went wrong, up to 300 characters. */
  error?: string;
  /** `error`: a fixed code. A failed tool call keeps the API's code, such as `outcome_unknown`. */
  code?: RunnerErrorCode;
  /** `wait`: run the step again after `for`, at `until`, or not before the later of the two. */
  wait?: { for?: string | number; until?: string; state?: RunnerJson };
  /** `skip`: why the run ends early. */
  reason?: string;
  /** In a preview: each write the step would have made. */
  wouldDo: WouldDo[];
  /** Events to record when the step succeeds. */
  emits: EmittedEvent[];
  /** The head of the step's console output. */
  log: string;
  /** True when the log was cut at MAX_LOG_BYTES. */
  logTruncated: boolean;
};
