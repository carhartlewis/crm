import { SessionUser } from "@comp/core/api";
import { createMemoryKv } from "@comp/core/kv";
import type { JsonValue } from "@comp/workflows/json";
import { afterAll, describe, expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Auth, type SessionInfo } from "../domains/auth/auth.ts";
import { Connections, type ConnectionsService } from "../domains/connections/connections.ts";
import { SlackLink } from "../domains/connections/slack-link/slack-link.ts";
import { SlackOAuth } from "../domains/connections/slack-link/slack-oauth.ts";
import { memoryConnections } from "../domains/connections/testing.ts";
import { Kv } from "../platform/kv.ts";
import { SlackRoutes } from "./slack-routes.ts";

/** Link Slack (`InternalSlackApi`) and its OAuth redirect over HTTP, as the web app and the channel call them. */

const WEB = "https://app.test";
const SECRET = "s".repeat(40);

const alice = new SessionUser({
  id: "u_alice",
  name: "Alice",
  email: "alice@example.com",
  emailVerified: true,
  image: null,
});

const sessions = new Map<string, SessionInfo>([
  ["session=alice", { user: alice, activeWorkspaceId: "ws_a" }],
  ["session=nows", { user: alice, activeWorkspaceId: null }],
]);

const FakeAuth = Layer.succeed(
  Auth,
  Auth.of({
    setMailConnection: () => Effect.void,
    googleTokens: () => Effect.die(new Error("Unexpected mail access")),
    handler: () => Effect.succeed(new Response(null, { status: 404 })),
    session: (headers) =>
      Effect.succeed(Option.fromNullishOr(sessions.get(headers.get("cookie") ?? ""))),
    authorizeMcp: () =>
      Effect.succeed({ passed: false, response: new Response(null, { status: 401 }) }),
    desktopStart: () => Effect.succeed(new Response(null, { status: 404 })),
    desktopFinish: () => Effect.succeed(new Response(null, { status: 404 })),
  }),
);

const unlinked: unknown[] = [];

const base = memoryConnections().service;

const slack: ConnectionsService["slack"] = {
  botToken: (team) => Effect.succeed(team === "T1" ? "xoxb-1" : null),
  member: (team, user) =>
    Effect.succeed(
      team === "T1" && user === "U1" ? { userId: "u_alice", workspaceId: "ws_a", since: 1 } : null,
    ),
  link: () => Effect.succeed({ ok: true }),
  unlink: (member) => Effect.sync(() => void unlinked.push(member)),
  linked: () => Effect.succeed(false),
};

const kv = createMemoryKv();

const config = ConfigProvider.fromUnknown({
  DATABASE_URL: "postgresql://none:none@127.0.0.1:1/none",
  REDIS_URL: "redis://127.0.0.1:1",
  BETTER_AUTH_SECRET: "a-test-secret-that-is-at-least-32-chars",
  BETTER_AUTH_URL: WEB,
  WEB_ORIGIN: WEB,
  GOOGLE_CLIENT_ID: "google",
  GOOGLE_CLIENT_SECRET: "google-secret",
  ELECTRIC_SECRET: "electric-secret-123",
  SLACK_CLIENT_ID: "slack-client",
  SLACK_CLIENT_SECRET: "slack-secret",
  AGENT_PROXY_SECRET: SECRET,
});

const services = Layer.mergeAll(
  Layer.succeed(Connections, { ...base, slack }),
  Layer.succeed(Kv, kv),
  ConfigProvider.layer(config),
);

const app = HttpRouter.toWebHandler(
  SlackRoutes.pipe(
    Layer.provide(SlackLink.layer.pipe(Layer.provide(SlackOAuth.layer))),
    Layer.provide([FakeAuth, services, HttpServer.layerServices]),
  ),
  { disableLogger: true },
);

afterAll(() => app.dispose());

const send = (method: string, path: string, headers: Record<string, string>, body?: JsonValue) =>
  app.handler(
    new Request(`http://api.test${path}`, {
      method,
      headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const member = { origin: WEB, cookie: "session=alice" };

const decodeStart = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }));

describe("Link Slack", () => {
  test("needs the web app's origin and a session with a workspace", async () => {
    const foreign = await send("POST", "/api/slack/connect", { ...member, origin: "https://x" });

    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("cache-control")).toBe("no-store");
    expect(await foreign.json()).toEqual({ message: "Invalid origin" });

    const noWorkspace = await send("POST", "/api/slack/connect", {
      ...member,
      cookie: "session=nows",
    });

    expect(noWorkspace.status).toBe(401);
    expect(noWorkspace.headers.get("cache-control")).toBe("no-store");
    expect(await noWorkspace.json()).toEqual({ message: "Choose a workspace first." });
  });

  test("connect answers Slack's sign-in URL and keeps the pending member", async () => {
    const response = await send("POST", "/api/slack/connect", member);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const { url } = decodeStart(await response.json());
    const slackUrl = new URL(url);
    const state = slackUrl.searchParams.get("state") ?? "";

    expect(slackUrl.origin + slackUrl.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(slackUrl.searchParams.get("client_id")).toBe("slack-client");
    expect(slackUrl.searchParams.get("redirect_uri")).toBe(`${WEB}/api/slack/callback`);
    expect(await kv.get("slack:oauth:" + state)).toBe(JSON.stringify(["u_alice", "ws_a"]));

    const badLoop = await send("POST", "/api/slack/connect?port=1&state=x", member);

    expect(badLoop.status).toBe(400);
    expect(await badLoop.json()).toEqual({ message: "Invalid desktop callback" });
  });

  test("unlink removes the member's link", async () => {
    const response = await send("DELETE", "/api/slack/connect", member);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({});
    expect(unlinked).toEqual([{ userId: "u_alice", workspaceId: "ws_a" }]);
  });

  test("redeem refuses a malformed or expired handoff", async () => {
    const malformed = await send("POST", "/api/slack/redeem", member, { handoff: "nope" });

    expect(malformed.status).toBe(400);
    expect(malformed.headers.get("cache-control")).toBe("no-store");
    expect(await malformed.json()).toEqual({ message: "Invalid Slack connection" });

    const expired = await send("POST", "/api/slack/redeem", member, { handoff: "a".repeat(64) });

    expect(expired.status).toBe(400);
    expect(await expired.json()).toEqual({
      message: "Slack authorization expired or failed. Link Slack again.",
    });
  });

  test("the callback sends a broken sign-in back to settings", async () => {
    const response = await send("GET", "/api/slack/callback?state=bad", {});

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${WEB}/settings/connections?error=failed`);
  });
});

describe("the Slack channel's lookups", () => {
  const channel = { authorization: `Bearer ${SECRET}` };

  test("need the shared secret and a well-formed identity", async () => {
    const stranger = await send("GET", "/api/agent/slack?team=T1", { authorization: "Bearer x" });

    expect(stranger.status).toBe(401);
    expect(stranger.headers.get("cache-control")).toBe("no-store");
    expect(await stranger.json()).toEqual({ message: "Unauthorized" });

    const bad = await send("GET", "/api/agent/slack?team=nope", channel);

    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control")).toBe("no-store");
    expect(await bad.json()).toEqual({ message: "Invalid identity" });
  });

  test("answer the team's bot token or the member behind a DM", async () => {
    const token = await send("GET", "/api/agent/slack?team=T1", channel);

    expect(token.headers.get("cache-control")).toBe("no-store");
    expect(await token.json()).toEqual({ token: "xoxb-1" });

    const person = await send("GET", "/api/agent/slack?team=T1&user=U1", channel);

    expect(await person.json()).toEqual({
      userId: "u_alice",
      workspaceId: "ws_a",
      since: 1,
      origin: WEB,
    });

    const unknown = await send("GET", "/api/agent/slack?team=T2", channel);

    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("cache-control")).toBe("no-store");
    expect(await unknown.json()).toEqual({ message: "Connect Slack to one Comp AI workspace." });
  });
});
