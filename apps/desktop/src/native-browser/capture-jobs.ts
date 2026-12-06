import { createHash } from "node:crypto";
import {
  DesktopCaptureAnswer,
  type DesktopCaptureJob,
  type DesktopCaptureResult,
} from "@comp/core/api";
import { browserPartition } from "@comp/core/desktop";
import { hostInSites, type PageReading } from "@comp/core/evidence-capture";
import { Option, Schema } from "effect";

/**
 * Scheduled captures that run in this app (ADR 0058): a sign-in whose site keeps its session to
 * the computer that signed in. The device check-in answer brings the member's pending jobs; each
 * one opens its page in the member's browser partition (where they signed in), and the app posts
 * what it saw. The agent judges the page from its reading (ADR 0061); the API keeps only the
 * text's hash.
 *
 * A job the API sends back to wait (`retry`: the page needs a sign-in, or was not judged yet)
 * waits longer after each try, so a lost sign-in does not open its page at every check-in. When
 * the member signs in to the job's site in this app's browser, the job runs at once.
 */

/** What the capture window read from the page. */
export interface PageCapture {
  readonly url: string;
  readonly title: string;
  readonly capturedAt: string;
  readonly viewport: {
    readonly width: number;
    readonly height: number;
    readonly deviceScale: number;
  };
  readonly userAgent: string;
  /** The whole visible text, for its hash. */
  readonly text: string;
  /** What the agent's judge reads. */
  readonly reading: PageReading;
  readonly png: Uint8Array;
}

/** Opens a page in a partition, waits for it and captures it. Throws when it can't. */
export type CapturePage = (input: {
  readonly partition: string;
  readonly url: string;
  readonly expectText: string | null;
  readonly fullPage: boolean;
}) => Promise<PageCapture>;

/** Calls `listener` with each cookie domain a partition sets; returns how to stop. */
export type WatchCookies = (partition: string, listener: (domain: string) => void) => () => void;

export interface CaptureJobRunnerDeps {
  readonly capture: CapturePage;
  /** Posts a job's result with the device token, and gives the API's answer. */
  readonly post: (
    token: string,
    jobId: string,
    result: DesktopCaptureResult,
  ) => Promise<DesktopCaptureAnswer>;
  readonly log: (message: string) => void;
  /**
   * A job's page needs its person to sign in again (ADR 0061): main shows a native
   * notification. Called at each such try; main decides how often to show it.
   */
  readonly onSigninNeeded?: (job: DesktopCaptureJob) => void;
  /** Cookie changes in a browser partition: a sign-in runs the waiting jobs at once. */
  readonly watchCookies?: WatchCookies;
  readonly now?: () => number;
  /** Runs `run` after `ms`; tests pass their own. */
  readonly later?: (run: () => void, ms: number) => void;
}

const HOUR_MS = 3_600_000;

/** How long a job waits after its `misses`-th `retry`: 2 h, 4 h, then 8 h. */
export function backoffMs(misses: number) {
  return Math.min(8, 2 ** Math.max(1, misses)) * HOUR_MS;
}

/** How long a sign-in's cookies may keep changing before the waiting jobs run. */
export const SIGNIN_SETTLE_MS = 10_000;

/** After a capture, cookie changes this soon are the capture window's own, not a sign-in. */
export const QUIET_AFTER_RUN_MS = 30_000;

/** A sign-in runs a waiting job at most this often. */
export const SIGNIN_RETRY_MIN_MS = 2 * 60_000;

const shows = (text: string, value: string | null) =>
  value === null || value === "" || text.toLowerCase().includes(value.toLowerCase());

/** The wire result for a page the window captured. */
export function resultOf(job: DesktopCaptureJob, page: PageCapture): DesktopCaptureResult {
  return {
    ok: true,
    png: page.png.toBase64(),
    url: page.url.slice(0, 4096),
    title: page.title.slice(0, 500),
    captured_at: page.capturedAt,
    viewport: {
      width: page.viewport.width,
      height: page.viewport.height,
      device_scale: page.viewport.deviceScale,
    },
    user_agent: page.userAgent.slice(0, 512),
    text_sha256: page.text ? createHash("sha256").update(page.text).digest("hex") : null,
    // Hints for an API from before ADR 0061; the agent judges the reading.
    shows_expected: shows(page.text, job.expect_text),
    shows_account: shows(`${page.text}\n${page.reading.labels}`, job.account),
    reading: page.reading,
  };
}

const reason = (cause: unknown) =>
  (cause instanceof Error && cause.message
    ? cause.message
    : "The page could not be captured."
  ).slice(0, 300);

interface Account {
  readonly userId: string;
  readonly workspaceId: string;
}

const partitionOf = (account: Account) => browserPartition(account.userId, account.workspaceId);

/** A job the API sent back to wait. */
interface Waiting {
  readonly job: DesktopCaptureJob;
  readonly token: string;
  readonly account: Account;
  readonly misses: number;
  /** When a check-in may run it again. */
  readonly until: number;
  /** When a sign-in last ran it. */
  readonly signinRunAt: number;
}

/**
 * Runs a check-in's jobs one after another. A job already running (a second check-in brought it
 * again) is not started twice; a failed post is logged, and the job comes again with the next
 * check-in. A job sent back to wait sits out check-ins until its backoff ends, or until its site
 * sets cookies in the member's browser: a sign-in.
 */
export function createCaptureJobRunner(deps: CaptureJobRunnerDeps) {
  const now = deps.now ?? Date.now;
  const later = deps.later ?? ((run, ms) => void setTimeout(run, ms));
  const running = new Set<string>();
  const waiting = new Map<string, Waiting>();
  /** Per partition: how to stop watching, and when its last capture ended. */
  const watched = new Map<string, { stop: () => void; quietUntil: number; pending: boolean }>();
  let queue = Promise.resolve();

  const unwatchIfIdle = (partition: string) => {
    const watch = watched.get(partition);

    if (!watch) return;

    for (const entry of waiting.values()) if (partitionOf(entry.account) === partition) return;

    watch.stop();
    watched.delete(partition);
  };

  const runOne = async (token: string, account: Account, job: DesktopCaptureJob) => {
    const partition = partitionOf(account);
    let result: DesktopCaptureResult;

    try {
      const page = await deps.capture({
        partition,
        url: job.url,
        expectText: job.expect_text,
        fullPage: job.full_page,
      });

      result = resultOf(job, page);
    } catch (cause) {
      result = { ok: false, stage: "open", error: reason(cause) };
    }

    const watch = watched.get(partition);

    if (watch) watch.quietUntil = now() + QUIET_AFTER_RUN_MS;

    let answer: DesktopCaptureAnswer;

    try {
      answer = await deps.post(token, job.id, result);
    } catch (cause) {
      deps.log(`capture job ${job.id}: the result was not delivered (${reason(cause)})`);

      return;
    }

    if (answer.status !== "retry") {
      waiting.delete(job.id);
      unwatchIfIdle(partition);

      return;
    }

    const before = waiting.get(job.id);
    const misses = (before?.misses ?? 0) + 1;

    waiting.set(job.id, {
      job,
      token,
      account,
      misses,
      until: now() + backoffMs(misses),
      signinRunAt: before?.signinRunAt ?? 0,
    });

    deps.log(`capture job ${job.id}: waits for a ${answer.reason ?? "later try"}, try ${misses}`);
    watchPartition(partition);

    if (answer.reason === "signin") deps.onSigninNeeded?.(job);
  };

  const enqueue = (token: string, account: Account, job: DesktopCaptureJob) => {
    if (running.has(job.id)) return;

    running.add(job.id);
    queue = queue.then(() => runOne(token, account, job)).finally(() => running.delete(job.id));
  };

  /** A sign-in in the member's browser: run the jobs that wait for its site. */
  const signedIn = (partition: string) => {
    const at = now();

    for (const entry of waiting.values()) {
      if (partitionOf(entry.account) !== partition) continue;

      if (at - entry.signinRunAt < SIGNIN_RETRY_MIN_MS) continue;

      waiting.set(entry.job.id, { ...entry, signinRunAt: at });
      enqueue(entry.token, entry.account, entry.job);
    }
  };

  function watchPartition(partition: string) {
    if (!deps.watchCookies || watched.has(partition)) return;

    const state = { stop: () => {}, quietUntil: now() + QUIET_AFTER_RUN_MS, pending: false };

    state.stop = deps.watchCookies(partition, (domain) => {
      if (state.pending || now() < state.quietUntil) return;

      const host = domain.replace(/^\./, "");

      const forAJob = [...waiting.values()].some(
        (entry) => partitionOf(entry.account) === partition && hostInSites(host, entry.job.sites),
      );

      if (!forAJob) return;

      // A sign-in sets many cookies: wait until they settle.
      state.pending = true;
      later(() => {
        state.pending = false;
        signedIn(partition);
      }, SIGNIN_SETTLE_MS);
    });

    watched.set(partition, state);
  }

  return (input: {
    readonly token: string;
    readonly account: Account;
    readonly jobs: readonly DesktopCaptureJob[];
  }) => {
    for (const job of input.jobs) {
      const wait = waiting.get(job.id);

      // Waiting: a newer token may come with the check-in.
      if (wait && now() < wait.until) {
        waiting.set(job.id, { ...wait, token: input.token, account: input.account });

        continue;
      }

      enqueue(input.token, input.account, job);
    }

    return queue;
  };
}

/** The API's answer to a result. */
const decodeAnswer = Schema.decodeUnknownOption(DesktopCaptureAnswer);

/** Posts a job's result to `POST /api/device-agent/capture-jobs/:id` with the device token. */
export function postCaptureResult(deps: {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly apiUrl: string;
  readonly path: string;
}): CaptureJobRunnerDeps["post"] {
  return async (token, jobId, result) => {
    const response = await deps.fetch(`${deps.apiUrl}${deps.path}/${encodeURIComponent(jobId)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(result),
      signal: AbortSignal.timeout(60_000),
    });

    if (!response.ok) throw new Error(`The API answered ${response.status}.`);

    const answer = decodeAnswer(await response.json().catch(() => null));

    return Option.getOrElse(answer, (): DesktopCaptureAnswer => ({ status: "failed" }));
  };
}
