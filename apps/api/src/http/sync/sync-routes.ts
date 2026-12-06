import { NoActiveWorkspace, Unauthorized } from "@comp/core/api";
import { Effect, Layer, Option, Result, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Auth } from "../../domains/auth/auth.ts";
import { Companies } from "../../domains/companies/companies.ts";
import { Electric } from "../../platform/electric.ts";
import { synced } from "./synced.ts";

const noStore = { "cache-control": "no-store", vary: "Cookie" };

const encodeError = Schema.encodeSync(Schema.Union([Unauthorized, NoActiveWorkspace]));

/** The same error bodies the HttpApi endpoints send, never cached. */
const syncError = (error: Unauthorized | NoActiveWorkspace) =>
  HttpServerResponse.jsonUnsafe(encodeError(error), {
    status: error instanceof Unauthorized ? 401 : 403,
    headers: noStore,
  });

/**
 * Electric shape proxy (raw routes: they stream Electric's body through). The session must be
 * signed in and `?workspace=` must be its active workspace with a membership; the table, row
 * filter, columns and secret are fixed here, and only Electric protocol params pass through.
 */
export const SyncRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const companies = yield* Companies;
    const electric = yield* Electric;

    for (const [path, specFor] of synced) {
      yield* router.add("GET", path, (request) =>
        Effect.gen(function* () {
          const headers = new Headers(request.headers);

          const session = yield* auth.session(headers).pipe(
            Effect.tapError((error) => Effect.logError("session lookup failed", error)),
            Effect.option,
            Effect.map(Option.flatten),
          );

          if (Option.isNone(session))
            return syncError(new Unauthorized({ message: "Not signed in" }));

          const query = new URL(request.url, "http://api").searchParams;

          const workspace = yield* companies
            .workspaceFor(
              { userId: session.value.user.id, activeWorkspaceId: session.value.activeWorkspaceId },
              query.get("workspace"),
            )
            .pipe(Effect.result);

          if (Result.isFailure(workspace)) {
            return syncError(workspace.failure);
          }

          const spec = specFor(workspace.success, session.value.user.id, query);

          if (!spec)
            return HttpServerResponse.text("Send a valid record ID for this subscription.", {
              status: 400,
              headers: noStore,
            });

          return yield* electric.sync(spec, query, headers).pipe(
            Effect.map(HttpServerResponse.fromWeb),
            Effect.catchTag("ElectricError", (error) =>
              Effect.logError("electric unreachable", error).pipe(
                Effect.as(
                  HttpServerResponse.text("Sync service unavailable", {
                    status: 502,
                    headers: noStore,
                  }),
                ),
              ),
            ),
          );
        }).pipe(Effect.interruptible),
      );
    }
  }),
);
