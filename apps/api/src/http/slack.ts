import { callbackFromUrl, loopbackUrl } from "./desktop.ts";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";
import { AppConfig } from "../config.ts";
import { Auth } from "../services/Auth.ts";
import { Connections } from "../services/Connections.ts";
import { Kv } from "../services/Kv.ts";

/**
 * Slack (spec 9.1.1). The company's Slack is a workspace connection of the `slack` entry, which
 * an owner or admin installs on the Slack vendor (`Connections`); its bot token is in the
 * connection's sealed credentials and its team id in `account_key`. Here each member links their
 * own Slack user once (Link Slack, Personal settings → Connections): the Slack sign-in returns
 * `team.id` and `authed_user.id`, and the API writes a `slack_member` row. The Slack channel finds
 * the member through that row and replies with the bot token of the team's connection.
 */

/** Link Slack asks for the member's identity only; the bot comes from the workspace's install. */
const LINK_USER_SCOPE = "identity.basic";

const grant = Schema.decodeUnknownOption(
  Schema.Struct({
    ok: Schema.Literal(true),
    team: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^T[A-Z0-9]+$/)) }),
    authed_user: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^[UW][A-Z0-9]+$/)) }),
  }),
);

const desktopPending = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      userId: Schema.String,
      workspaceId: Schema.String,
      port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
      state: Schema.String.check(Schema.isPattern(/^[\w-]{16,128}$/)),
    }),
  ),
);

const json = (value: Record<string, string | number>, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });

const fail = (message: string, status: number) => json({ message }, status);

export const SlackRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const config = yield* AppConfig;
    const kv = yield* Kv;
    const auth = yield* Auth;
    const connections = yield* Connections;
    const callback = new URL("/api/slack/callback", config.webOrigin).href;
    const clientId = Option.getOrNull(config.slackClientId);
    const clientSecret = Option.getOrNull(config.slackClientSecret);

    const session = (req: Request) =>
      Effect.runPromise(auth.session(req.headers).pipe(Effect.map(Option.getOrNull)));

    const finish = (outcome: { ok: true } | { ok: false; message: string }) => {
      const url = new URL("/settings/connections", config.webOrigin);

      if (outcome.ok) url.searchParams.set("linked", "slack");
      else url.searchParams.set("error", outcome.message);

      return Response.redirect(url.href, 303);
    };

    const failed = { ok: false, message: "failed" } as const;

    const connect = async (req: Request) => {
      if (req.headers.get("origin") !== config.webOrigin.origin) return fail("Invalid origin", 403);
      const who = await session(req);

      if (!who?.activeWorkspaceId) return fail("Choose a workspace first.", 401);

      if (req.method === "DELETE") {
        await connections.slack.unlink({
          userId: who.user.id,
          workspaceId: who.activeWorkspaceId,
        });

        return json({});
      }

      if (!clientId || !clientSecret) return fail("Slack is not configured for Comp AI yet.", 503);
      const state = randomBytes(32).toString("hex");
      const start = new URL(req.url);
      const loop = Option.getOrNull(callbackFromUrl(start));

      if ((start.searchParams.has("port") || start.searchParams.has("state")) && !loop)
        return fail("Invalid desktop callback", 400);

      const pending = loop
        ? { userId: who.user.id, workspaceId: who.activeWorkspaceId, ...loop.callback }
        : [who.user.id, who.activeWorkspaceId];

      await kv.set("slack:oauth:" + state, JSON.stringify(pending), 600);
      const url = new URL("https://slack.com/oauth/v2/authorize");
      url.search = new URLSearchParams({
        client_id: clientId,
        user_scope: LINK_USER_SCOPE,
        redirect_uri: callback,
        state,
      }).toString();

      return json({ url: url.href });
    };

    /** Redeems the code and links the member's Slack user. */
    const link = async (code: string, userId: string, workspaceId: string) => {
      if (!clientId || !clientSecret) return failed;

      const res = await fetch("https://slack.com/api/oauth.v2.access", {
        method: "POST",
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: Redacted.value(clientSecret),
          code,
          redirect_uri: callback,
        }),
      });

      const result = grant(await res.json().catch(() => null));

      if (!res.ok || Option.isNone(result)) return failed;

      const { team, authed_user } = result.value;

      // The user token Slack also returns is never kept: the link needs only who they are.
      return connections.slack.link({ userId, workspaceId }, team.id, authed_user.id);
    };

    // The Slack browser has its own cookies. Only the initiating desktop session may redeem the loopback receipt.
    yield* router.add("POST", "/api/slack/redeem", () =>
      HttpEffect.fromWebHandler(async (req) => {
        if (req.headers.get("origin") !== config.webOrigin.origin)
          return fail("Invalid origin", 403);
        const who = await session(req);

        if (!who?.activeWorkspaceId) return fail("Choose a workspace first.", 401);

        const input = Schema.decodeUnknownOption(
          Schema.Struct({ handoff: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)) }),
        )(await req.json().catch(() => null));

        if (Option.isNone(input)) return fail("Invalid Slack connection", 400);

        const key =
          "slack:redeem:" + input.value.handoff + ":" + who.user.id + ":" + who.activeWorkspaceId;

        const code = await kv.take(key);

        if (!code) return fail("Slack authorization expired or failed. Link Slack again.", 400);

        const linked = await link(code, who.user.id, who.activeWorkspaceId);

        if (!linked.ok)
          return fail(
            linked.message === "failed"
              ? "Slack authorization expired or failed. Link Slack again."
              : linked.message,
            400,
          );

        return json({});
      }),
    );

    /** Whether the member linked their own Slack user in the active workspace. */
    const linkStatus = async (req: Request) => {
      const who = await session(req);

      if (!who?.activeWorkspaceId) return fail("Choose a workspace first.", 401);

      const isLinked = await connections.slack.linked({
        userId: who.user.id,
        workspaceId: who.activeWorkspaceId,
      });

      return Response.json({ linked: isLinked }, { headers: { "cache-control": "no-store" } });
    };

    yield* router.add("GET", "/api/slack/link", () => HttpEffect.fromWebHandler(linkStatus));
    yield* router.add("POST", "/api/slack/connect", () => HttpEffect.fromWebHandler(connect));
    yield* router.add("DELETE", "/api/slack/connect", () => HttpEffect.fromWebHandler(connect));
    yield* router.add("GET", "/api/slack/callback", () =>
      HttpEffect.fromWebHandler(async (req) => {
        const params = new URL(req.url).searchParams;
        const state = params.get("state") ?? "";

        if (!/^[a-f0-9]{64}$/.test(state) || !clientId || !clientSecret) return finish(failed);

        const pending = await kv.take("slack:oauth:" + state);
        const code = params.get("code");

        const desktop = Option.getOrNull(desktopPending(pending));

        if (desktop) {
          const { userId, workspaceId } = desktop;
          const handoff = randomBytes(32).toString("hex");

          if (code)
            await kv.set("slack:redeem:" + handoff + ":" + userId + ":" + workspaceId, code, 120);

          return Response.redirect(
            loopbackUrl(desktop, code ? { code: handoff } : { error: "denied" }).href,
            303,
          );
        }

        const who = await session(req);

        if (
          !code ||
          !who?.activeWorkspaceId ||
          pending !== JSON.stringify([who.user.id, who.activeWorkspaceId])
        )
          return finish(failed);

        return finish(await link(code, who.user.id, who.activeWorkspaceId));
      }),
    );

    // Only the signed Slack channel may resolve an installation or the person behind a DM.
    yield* router.add("GET", "/api/agent/slack", () =>
      HttpEffect.fromWebHandler(async (req) => {
        const secret = Option.getOrNull(config.agentProxySecret);
        const given = Buffer.from(req.headers.get("authorization") ?? "");
        const expected = Buffer.from("Bearer " + (secret ? Redacted.value(secret) : ""));

        if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected))
          return fail("Unauthorized", 401);
        const params = new URL(req.url).searchParams;
        const team = params.get("team") ?? "";
        const user = params.get("user");

        if (!/^T[A-Z0-9]+$/.test(team) || (user !== null && !/^[UW][A-Z0-9]+$/.test(user)))
          return fail("Invalid identity", 400);

        if (!user) {
          const token = await connections.slack.botToken(team);

          return token ? json({ token }) : fail("Connect Slack to one Comp AI workspace.", 404);
        }

        const member = await connections.slack.member(team, user);

        if (!member) return fail("Link Slack to one Comp AI workspace.", 404);

        return json({ ...member, origin: config.webOrigin.origin });
      }),
    );
  }),
);
