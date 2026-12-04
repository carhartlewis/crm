import { CompApi, CurrentSession, CurrentUser } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { BrowserSignins } from "../services/browser-signins.ts";
import type { Actor } from "../services/record-writes.ts";

/**
 * The browser sign-in endpoints (ADR 0058): owners and admins start a save and remove a sign-in
 * with their session. The save itself comes from the desktop app's main process with the
 * single-use code alone, never with a session cookie.
 */

const actor = Effect.gen(function* () {
  const user = yield* CurrentUser;
  const session = yield* CurrentSession;

  return { userId: user.id, activeWorkspaceId: session.activeWorkspaceId } satisfies Actor;
});

const as = <A, E, R>(fn: (who: Actor) => Effect.Effect<A, E, R>) => Effect.flatMap(actor, fn);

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
