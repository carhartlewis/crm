import { timingSafeEqual } from "node:crypto";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AppConfig } from "../../config.ts";
import { Auth } from "../../domains/auth/auth.ts";
import { Connections } from "../../domains/connections/connections.ts";
import { SlackLink } from "../../domains/connections/slack-link/slack-link.ts";
import { callbackFromUrl } from "../desktop.ts";
import { privateAnswer, refuseBadInput } from "./agent-token.ts";
import { BadRequest, Missing, NotConfigured, NotSignedIn, Refused } from "./failures.ts";
import { InternalSlackApi } from "./internal-api.ts";
import { SlackChannel, SlackMember, SlackSession } from "./slack-api.ts";

/** The web app's origin and a signed-in session with an active workspace. */
export const slackSessionLayer = Layer.effect(
  SlackSession,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const auth = yield* Auth;

    return SlackSession.of((httpEffect, { endpoint }) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (request.headers["origin"] !== config.webOrigin.origin)
          return yield* new Refused({ message: "Invalid origin" });

        const session = yield* Effect.orDie(auth.session(new Headers(request.headers)));
        const who = Option.getOrNull(session);

        if (!who?.activeWorkspaceId)
          return yield* new NotSignedIn({ message: "Choose a workspace first." });

        return yield* httpEffect.pipe(
          Effect.map(privateAnswer),
          Effect.catch(
            refuseBadInput(endpoint, "Invalid request", (message) => new BadRequest({ message })),
          ),
          Effect.provideService(SlackMember, {
            userId: who.user.id,
            workspaceId: who.activeWorkspaceId,
          }),
        );
      }),
    );
  }),
);

/** Only the signed Slack channel may resolve an installation or the person behind a DM. */
export const slackChannelLayer = Layer.effect(
  SlackChannel,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const secret = Option.getOrNull(config.agentProxySecret);
    const expected = Buffer.from("Bearer " + (secret ? Redacted.value(secret) : ""));

    return SlackChannel.of((httpEffect, { endpoint }) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const given = Buffer.from(request.headers["authorization"] ?? "");

        if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected))
          return yield* new NotSignedIn({ message: "Unauthorized" });

        return yield* httpEffect.pipe(
          Effect.map(privateAnswer),
          Effect.catch(
            refuseBadInput(
              endpoint,
              "Invalid identity",
              (message) => new BadRequest({ message }),
              "Query",
            ),
          ),
        );
      }),
    );
  }),
);

/** Link Slack for members, and the Slack channel's lookups. */
export const SlackHandlers = HttpApiBuilder.group(
  InternalSlackApi,
  "slack",
  Effect.fn(function* (handlers) {
    const config = yield* AppConfig;
    const connections = yield* Connections;
    const link = yield* SlackLink;

    return (
      handlers
        .handle("connect", ({ request }) =>
          Effect.gen(function* () {
            const member = yield* SlackMember;
            const start = new URL(request.url, config.webOrigin);
            const loop = Option.getOrNull(callbackFromUrl(start));
            const named = start.searchParams.has("port") || start.searchParams.has("state");

            const desktop = loop
              ? { port: loop.callback.port, state: loop.callback.state }
              : named
                ? "malformed"
                : null;

            return yield* link.connect(member, desktop).pipe(
              Effect.catchTags({
                SlackNotConfigured: ({ message }) => Effect.fail(new NotConfigured({ message })),
                InvalidDesktopCallback: ({ message }) => Effect.fail(new BadRequest({ message })),
              }),
            );
          }),
        )
        .handle("unlink", () =>
          Effect.flatMap(SlackMember, connections.slack.unlink).pipe(Effect.as({})),
        )
        // The Slack browser has its own cookies. Only the initiating desktop session may redeem the
        // loopback receipt.
        .handle("redeem", ({ payload }) =>
          Effect.flatMap(SlackMember, (member) =>
            link.redeem(member, payload.handoff).pipe(
              Effect.as({}),
              Effect.catchTag("SlackLinkFailed", ({ message }) =>
                Effect.fail(new BadRequest({ message })),
              ),
            ),
          ),
        )
        .handle("channel", ({ query }) =>
          Effect.gen(function* () {
            if (!query.user) {
              const token = yield* connections.slack.botToken(query.team);

              if (!token)
                return yield* new Missing({ message: "Connect Slack to one Comp AI workspace." });

              return { token };
            }

            const member = yield* connections.slack.member(query.team, query.user);

            if (!member)
              return yield* new Missing({ message: "Link Slack to one Comp AI workspace." });

            return { ...member, origin: config.webOrigin.origin };
          }),
        )
    );
  }),
);
