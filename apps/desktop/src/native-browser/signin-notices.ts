import type { DesktopCaptureJob } from "@comp/core/api";

/**
 * Native notifications for sign-ins that scheduled captures wait for (ADR 0061). Main sees a
 * capture job come back as needing a sign-in at a check-in, which runs even while the window is
 * closed, so the notice comes from main, not from the page. A click opens the window and hands
 * the sign-in to the page, which starts the chat whose browser signs in again; the waiting
 * capture then runs by itself.
 */

/** The shortest time between two notices for one sign-in. */
export const SIGNIN_NOTICE_GAP_MS = 4 * 3_600_000;

export interface SigninNotice {
  readonly title: string;
  readonly body: string;
  readonly onClick: () => void;
}

export interface SigninNoticesDeps {
  /** Shows a native notification. */
  readonly show: (notice: SigninNotice) => void;
  /** The window is in front: the page shows its own notice, so main stays quiet. */
  readonly windowFocused: () => boolean;
  /** Opens the window and tells the page a sign-in is asked for. */
  readonly request: () => void;
  readonly now: () => number;
}

/** The notice's words for a job's sign-in. */
export function signinNoticeText(label: string) {
  return {
    title: `Sign in to ${label} again`,
    body: "A scheduled evidence capture is waiting for you. Click to sign in; it carries on by itself after.",
  };
}

export function createSigninNotices(deps: SigninNoticesDeps) {
  const shownAt = new Map<string, number>();
  let pending: string | null = null;

  return {
    /** A job's page needs its person: tell them, at most once per gap for each sign-in. */
    needed: (job: DesktopCaptureJob) => {
      const signinId = job.signin_id;

      if (!signinId || deps.windowFocused()) return;

      const last = shownAt.get(signinId);

      if (last !== undefined && deps.now() - last < SIGNIN_NOTICE_GAP_MS) return;

      shownAt.set(signinId, deps.now());

      const label = job.signin_label || job.sites[0] || new URL(job.url).hostname;

      deps.show({
        ...signinNoticeText(label),
        onClick: () => {
          pending = signinId;
          deps.request();
        },
      });
    },
    /** The sign-in the person clicked a notice for, once. */
    take: () => {
      const signinId = pending;

      pending = null;

      return signinId;
    },
  };
}
