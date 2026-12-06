import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { AppConfig } from "../config.ts";
import { Auth } from "../domains/auth/auth.ts";
import { type LinkOutcome, SlackLink } from "../domains/connections/slack-link/slack-link.ts";
import { loopbackUrl } from "./desktop.ts";
import { SlackApiRoutes } from "./internal-api/internal-routes.ts";

/**
 * Slack's OAuth redirect for Link Slack (spec 9.1.1): a raw route, because it answers with a
 * redirect. The JSON endpoints (`/api/slack/connect`, `/api/slack/redeem`, `/api/agent/slack`) are
 * in the internal API (`internal-api/slack-handlers.ts`); the flow is `SlackLink`'s.
 */

const SlackCallbackRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const config = yield* AppConfig;
    const auth = yield* Auth;
    const link = yield* SlackLink;

    /** Back to Personal settings → Connections, with the outcome. */
    const finish = (outcome: LinkOutcome) => {
      const url = new URL("/settings/connections", config.webOrigin);

      if (outcome.ok) url.searchParams.set("linked", "slack");
      else url.searchParams.set("error", outcome.message);

      return HttpServerResponse.redirect(url.href, { status: 303 });
    };

    yield* router.add("GET", "/api/slack/callback", (request) =>
      Effect.gen(function* () {
        const params = new URL(request.url, config.webOrigin).searchParams;

        // The signed-in member, read only for a sign-in from the web app.
        const member = Effect.map(
          Effect.orDie(auth.session(new Headers(request.headers))),
          (session) => {
            const who = Option.getOrNull(session);

            return who?.activeWorkspaceId
              ? { userId: who.user.id, workspaceId: who.activeWorkspaceId }
              : null;
          },
        );

        const answer = yield* link.callback(params.get("state") ?? "", params.get("code"), member);

        return answer.to === "desktop"
          ? HttpServerResponse.redirect(loopbackUrl(answer.desktop, answer.result).href, {
              status: 303,
            })
          : finish(answer.outcome);
      }),
    );
  }),
);

/** Link Slack: its JSON endpoints (`InternalSlackApi`) and the OAuth redirect. */
export const SlackRoutes = Layer.mergeAll(SlackApiRoutes, SlackCallbackRoutes);
