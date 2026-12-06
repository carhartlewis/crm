import type {
  BrowserCookie,
  CaptureActor,
  CaptureFacts,
  PageJudgeRequest,
  PageReading,
  PageVerdict,
  PageVerdictKind,
} from "@comp/core/evidence-capture";

/**
 * The seams between the parts of ADR 0058, so each part is built and tested on its own:
 *
 * - `CaptureStore` (`evidence-captures.ts`): takes a PNG and the facts its capturer read, hashes
 *   it, stores the original, the stamped PDF and the manifest, and asks for a timestamp.
 * - `SigninVault` (`browser-signins.ts`): opens a saved sign-in's cookies for the browser runner,
 *   seals the rotated ones back, and marks a sign-in lost.
 * - `CaptureRunner` (`browser-runner.ts`): opens a page with a sign-in's cookies in a sandbox
 *   that reaches only its sites, checks it is ready, and captures it.
 * - `CaptureRuns` (`capture-runs.ts`): resumes the workflow steps that wait for a sign-in.
 * - `PageJudge` (`page-judge.ts`): asks the agent what a captured page shows (ADR 0061).
 */

export interface CaptureInput {
  readonly workspaceId: string;
  /** The evidence item the capturer named; checked to be in the workspace. */
  readonly evidenceId: string | null;
  readonly actor: CaptureActor;
  /** The PNG exactly as the browser made it. */
  readonly png: Uint8Array;
  readonly facts: CaptureFacts;
}

export interface CreatedCapture {
  readonly id: string;
  readonly sha256: string;
  readonly stampedSha256: string;
  readonly capturedAt: string;
  readonly receivedAt: string;
  /** Whether a timestamp authority answered. */
  readonly timestamped: boolean;
}

/** A capture that could not be stored: the reason is safe to show. */
export class CaptureRefused extends Error {
  override readonly name = "CaptureRefused";
}

export interface CaptureStore {
  readonly create: (input: CaptureInput) => Promise<CreatedCapture>;
}

/** A saved sign-in, opened for one run. */
export interface OpenedSignin {
  readonly id: string;
  readonly workspaceId: string;
  readonly ownerUserId: string | null;
  readonly label: string;
  readonly sites: readonly string[];
  readonly account: string | null;
  readonly status: "active" | "needs_login" | "paused";
  /** Where its captures run: Comp AI's runner, or its owner's desktop app. */
  readonly runner: "sandbox" | "desktop";
  /** No run has used it since it was saved. */
  readonly fresh: boolean;
  readonly cookies: readonly BrowserCookie[];
}

export interface SigninVault {
  /** Null when the sign-in is gone or not in the workspace. */
  readonly open: (workspaceId: string, signinId: string) => Promise<OpenedSignin | null>;
  /** Seals the cookies a run ended with, and records the use. */
  readonly saveRotated: (
    workspaceId: string,
    signinId: string,
    cookies: readonly BrowserCookie[],
  ) => Promise<void>;
  /**
   * Sets `needs_login` and records one `browser_signin.lost`, in one transaction; nothing when it
   * already needs a sign-in.
   */
  readonly markLost: (workspaceId: string, signinId: string) => Promise<void>;
  /**
   * Touches a sign-in that still needs one (`updated_at`), so its owner's app shows its notice
   * again; nothing for a sign-in that works.
   */
  readonly remind: (workspaceId: string, signinId: string) => Promise<void>;
  /**
   * Moves its captures to its owner's desktop app: its site would not accept the session from
   * another computer.
   */
  readonly useDesktop: (workspaceId: string, signinId: string) => Promise<void>;
  /**
   * A capture just worked with it: a sign-in that needed one is working again, which records one
   * `browser_signin.restored` and wakes its waiting steps.
   */
  readonly markWorking: (workspaceId: string, signinId: string) => Promise<void>;
}

/** Why a run did not capture. */
export type CaptureRunFailure =
  /** The agent judged that the page needs a sign-in: signed out, "verify it's you", or another account. */
  | "signin_lost"
  /** The agent judged the page signed in, but not showing what the capture is for. */
  | "recipe_stale"
  /** No sandbox credentials. */
  | "runner_unavailable"
  /** The agent could not judge the page now; the step tries again later. */
  | "judge_unavailable"
  /** The page did not load, the sandbox failed, or the agent judged it an error page. */
  | "page_failed";

/** The agent's answer, or why there is none now. */
export type PageJudgement =
  | { readonly kind: "judged"; readonly verdict: PageVerdict }
  | { readonly kind: "unavailable"; readonly message: string };

export interface PageJudge {
  /** Never throws: an agent that does not answer is `unavailable`. */
  readonly judge: (request: PageJudgeRequest) => Promise<PageJudgement>;
}

/** What a capturer saw on the page, for the judge. Only the PNG and facts are ever stored. */
export interface ObservedPage {
  readonly url: string;
  readonly title: string;
  readonly reading: PageReading;
}

export interface CaptureRunInput {
  readonly url: string;
  readonly sites: readonly string[];
  readonly cookies: readonly BrowserCookie[];
  readonly expectText?: string | undefined;
  readonly account?: string | undefined;
  /** What the page must show, for the judge: the step's proof summary. */
  readonly purpose?: string | undefined;
  readonly fullPage: boolean;
  readonly signal?: AbortSignal;
}

export type CaptureRunOutcome =
  | {
      readonly ok: true;
      readonly png: Uint8Array;
      readonly facts: CaptureFacts;
      /** The cookies the browser ended with, to seal back. */
      readonly cookies: readonly BrowserCookie[];
    }
  | {
      readonly ok: false;
      readonly failure: CaptureRunFailure;
      readonly message: string;
      /** The agent's verdict, when it judged the page. */
      readonly verdict?: PageVerdictKind;
    };

export interface CaptureRunner {
  readonly run: (input: CaptureRunInput) => Promise<CaptureRunOutcome>;
}

export interface CaptureRuns {
  /** Wakes every workflow step in the workspace that waits for this sign-in. */
  readonly resumeSignin: (workspaceId: string, signinId: string) => Promise<void>;
  /** Wakes one waiting step, such as when its desktop capture came back. */
  readonly resumeStep: (runId: string, nodeKey: string) => Promise<void>;
}
