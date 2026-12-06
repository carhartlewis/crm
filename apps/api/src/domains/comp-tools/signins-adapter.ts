/** Saved browser sign-ins as Effects for the scheduling tool (ADR 0058, 0062). */
import type { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { BrowserSigninsService } from "../browser-signins/browser-signins.ts";

/** The caller's own sign-in for a site, made for a scheduled capture. */
export const scheduleSignin =
  (signins: Pick<BrowserSigninsService, "forSchedule">) =>
  (
    caller: { readonly userId: string; readonly workspaceId: string },
    site: string,
    signinUrl: string,
  ): Effect.Effect<string, StoreError> =>
    signins.forSchedule({ ...caller, site, signinUrl });
