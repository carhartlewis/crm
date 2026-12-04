import { BROWSER_SIGNINS_SYNC_PATH, type BrowserSigninInfo } from "@comp/core/api";
import { readOnly } from "../read-only-collection.ts";

/**
 * Browser sign-ins (ADR 0058): the sign-ins scheduled captures use, made when a member schedules
 * a capture. The shape leaves out the sealed cookies. The web app only watches them, to tell a
 * member when theirs needs a sign-in again.
 */

export type BrowserSignin = BrowserSigninInfo;

export const browserSigninsCollection = readOnly<BrowserSignin>(
  "browser-signins",
  BROWSER_SIGNINS_SYNC_PATH,
);
