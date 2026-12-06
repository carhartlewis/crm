import type { BrowserSigninInfo } from "@comp/core/api";

/**
 * The owner's notice when a saved browser sign-in stops working (ADR 0058): its scheduled
 * captures wait until they sign in again. Only a change seen while the app is open counts, not
 * rows a sync loads: the hub's task covers the rest. A step that looks again while the sign-in is
 * still lost touches its row (ADR 0061), and the notice comes again, at most once an hour.
 */

type Signin = Pick<
  BrowserSigninInfo,
  "id" | "label" | "owner_user_id" | "status" | "sites" | "updated_at"
>;

/** One change of a synced sign-in, as TanStack DB reports it. */
export interface SigninChange {
  readonly type: "insert" | "update" | "delete";
  readonly value: Signin;
  readonly previousValue?: Signin | undefined;
}

/** The shortest time between two notices for one sign-in. */
export const NOTICE_GAP_MS = 3_600_000;

/**
 * Whether this change asks the viewer to sign in: their own sign-in turning to `needs_login`, or
 * a reminder for one that still needs it, and no notice for it in the last hour.
 */
export function needsNotice(
  change: SigninChange,
  userId: string,
  lastShownAt: number | undefined,
  now: number,
) {
  const { value, previousValue } = change;

  if (change.type !== "update" || value.owner_user_id !== userId) return false;

  if (value.status !== "needs_login") return false;

  const lost = previousValue?.status !== "needs_login";
  const reminded = !lost && previousValue?.updated_at !== value.updated_at;

  if (!lost && !reminded) return false;

  return lastShownAt === undefined || now - lastShownAt >= NOTICE_GAP_MS;
}

export function signinLostNotice(signin: Signin) {
  return {
    title: `Sign in to ${signin.label} again`,
    body: `Your scheduled evidence captures from ${signin.sites.join(", ") || "the site"} wait until you sign in again in Comp AI's browser. They carry on by themselves after.`,
  };
}
