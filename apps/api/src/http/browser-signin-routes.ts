import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { BrowserSignins } from "../domains/browser-signins/browser-signins.ts";
import { as } from "./actor.ts";

/**
 * The browser sign-in endpoints (ADR 0058): owners and admins start a save and remove a sign-in
 * with their session. The save itself comes from the desktop app's main process with the
 * single-use code alone, never with a session cookie.
 */

export const BrowserSigninsHandlers = HttpApiBuilder.group(
  CompApi,
  "browserSignins",
  Effect.fn(function* (handlers) {
    const signins = yield* BrowserSignins;

    return handlers
      .handle("startSave", ({ payload }) => as((who) => signins.startSave(who, payload)))
      .handle("save", ({ payload }) => signins.save(payload))
      .handle("remove", ({ params }) => as((who) => signins.remove(who, params.id)))
      .handle("setRunner", ({ params, payload }) =>
        as((who) => signins.setRunner(who, params.id, payload.runner)),
      );
  }),
);
