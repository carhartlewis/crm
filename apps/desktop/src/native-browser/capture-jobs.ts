import { createHash } from "node:crypto";
import type { DesktopCaptureJob, DesktopCaptureResult } from "@comp/core/api";
import { browserPartition } from "@comp/core/desktop";

/**
 * Scheduled captures that run in this app (ADR 0058): a sign-in whose site keeps its session to
 * the computer that signed in. The device check-in answer brings the member's pending jobs; each
 * one opens its page in the member's browser partition (where they signed in), and the app posts
 * what it saw. The API judges it: this side only reads the page. The page's text never leaves the
 * computer, only its hash and whether it shows the expected text and account.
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
  readonly text: string;
  readonly png: Uint8Array;
}

/** Opens a page in a partition, waits for it and captures it. Throws when it can't. */
export type CapturePage = (input: {
  readonly partition: string;
  readonly url: string;
  readonly expectText: string | null;
  readonly fullPage: boolean;
}) => Promise<PageCapture>;

export interface CaptureJobRunnerDeps {
  readonly capture: CapturePage;
  /** Posts a job's result with the device token. */
  readonly post: (token: string, jobId: string, result: DesktopCaptureResult) => Promise<void>;
  readonly log: (message: string) => void;
}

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
    shows_expected: shows(page.text, job.expect_text),
    shows_account: shows(page.text, job.account),
  };
}

const reason = (cause: unknown) =>
  (cause instanceof Error && cause.message
    ? cause.message
    : "The page could not be captured."
  ).slice(0, 300);

/**
 * Runs a check-in's jobs one after another. A job already running (a second check-in brought it
 * again) is not started twice; a failed post is logged, and the job comes again with the next
 * check-in.
 */
export function createCaptureJobRunner(deps: CaptureJobRunnerDeps) {
  const running = new Set<string>();
  let queue = Promise.resolve();

  const runOne = async (
    token: string,
    account: { readonly userId: string; readonly workspaceId: string },
    job: DesktopCaptureJob,
  ) => {
    let result: DesktopCaptureResult;

    try {
      const page = await deps.capture({
        partition: browserPartition(account.userId, account.workspaceId),
        url: job.url,
        expectText: job.expect_text,
        fullPage: job.full_page,
      });

      result = resultOf(job, page);
    } catch (cause) {
      result = { ok: false, stage: "open", error: reason(cause) };
    }

    try {
      await deps.post(token, job.id, result);
    } catch (cause) {
      deps.log(`capture job ${job.id}: the result was not delivered (${reason(cause)})`);
    }
  };

  return (input: {
    readonly token: string;
    readonly account: { readonly userId: string; readonly workspaceId: string };
    readonly jobs: readonly DesktopCaptureJob[];
  }) => {
    for (const job of input.jobs) {
      if (running.has(job.id)) continue;

      running.add(job.id);
      queue = queue
        .then(() => runOne(input.token, input.account, job))
        .finally(() => running.delete(job.id));
    }

    return queue;
  };
}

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
  };
}
