import { CompApi, USAGE_EXPORT_PATH } from "@comp/core/api";
import { Effect, Layer, Option, Result } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Auth } from "../domains/auth/auth.ts";
import { Usage } from "../domains/usage/usage.ts";
import { actor } from "./actor.ts";

export const UsageHandlers = HttpApiBuilder.group(CompApi, "usage", (handlers) =>
  Effect.gen(function* () {
    const usage = yield* Usage;

    return handlers
      .handle("summary", ({ query }) =>
        Effect.flatMap(actor, (who) => usage.summary(who, query.month)),
      )
      .handle("record", ({ params }) =>
        Effect.flatMap(actor, (who) => usage.record(who, params.id)),
      );
  }),
);

/**
 * The month's usage as CSV (ADR 0027), for billing: a raw route so it downloads as a file. Signed
 * in, in the active workspace; admins also get what each call cost.
 */
export const UsageExportRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const usage = yield* Usage;

    yield* router.add("GET", USAGE_EXPORT_PATH, (request) =>
      Effect.gen(function* () {
        const session = yield* auth
          .session(new Headers(request.headers))
          .pipe(Effect.option, Effect.map(Option.flatten));

        if (Option.isNone(session)) {
          return HttpServerResponse.text("Not signed in", { status: 401 });
        }

        const month = new URL(request.url, "http://api").searchParams.get("month") ?? undefined;

        const csv = yield* usage
          .exportCsv(
            { userId: session.value.user.id, activeWorkspaceId: session.value.activeWorkspaceId },
            month,
          )
          .pipe(Effect.result);

        if (Result.isFailure(csv)) {
          return HttpServerResponse.text(csv.failure.message, { status: 400 });
        }

        return HttpServerResponse.text(csv.success, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="usage-${month ?? "this-month"}.csv"`,
            "cache-control": "no-store",
          },
        });
      }),
    );
  }),
);
