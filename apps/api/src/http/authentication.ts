import { Authentication, CurrentSession, CurrentUser, Unauthorized } from "@comp/core/api";
import { Effect, Layer, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { Auth } from "../domains/auth/auth.ts";

/**
 * Server side of the shared `Authentication` middleware: better-auth cookie → `CurrentUser` and
 * `CurrentSession` (the session's active workspace).
 */
export const authenticationLayer = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const auth = yield* Auth;

    return Authentication.of((httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        const session = yield* auth.session(new Headers(request.headers)).pipe(
          Effect.tapError((error) => Effect.logError("session lookup failed", error)),
          Effect.mapError(() => new Unauthorized({ message: "Session lookup failed" })),
        );

        if (Option.isNone(session)) {
          return yield* new Unauthorized({ message: "Not signed in" });
        }

        return yield* httpEffect.pipe(
          Effect.provideService(CurrentUser, session.value.user),
          Effect.provideService(CurrentSession, {
            activeWorkspaceId: session.value.activeWorkspaceId,
          }),
        );
      }),
    );
  }),
);
