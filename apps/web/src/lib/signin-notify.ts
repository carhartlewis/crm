import type { BrowserSigninInfo } from "@comp/core/api";

/**
 * The owner's notice when a saved browser sign-in stops working (ADR 0058): its scheduled
 * captures wait until they sign in again. Only a change seen while the app is open counts, not
 * rows a sync loads: the hub's task covers the rest.
 */

type Signin = Pick<BrowserSigninInfo, "id" | "label" | "owner_user_id" | "status" | "sites">;

/** One change of a synced sign-in, as TanStack DB reports it. */
export interface SigninChange {
  readonly type: "insert" | "update" | "delete";
  readonly value: Signin;
  readonly previousValue?: Signin | undefined;
}

/** Whether this change is the viewer's own sign-in turning to `needs_login`. */
export function isNewLoss(change: SigninChange, userId: string) {
  return (
    change.type === "update" &&
    change.value.owner_user_id === userId &&
    change.value.status === "needs_login" &&
    change.previousValue?.status !== "needs_login"
  );
}

export function signinLostNotice(signin: Signin) {
  return {
    title: `Sign in to ${signin.label} again`,
    body: `Your scheduled evidence captures from ${signin.sites.join(", ") || "the site"} wait until you sign in again in Comp AI's browser.`,
  };
}
