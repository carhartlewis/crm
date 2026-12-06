import { describe, expect, test } from "bun:test";
import { createAuth } from "@comp/core/auth";
import { AGENT_TOKEN_TTL_MS, mintAgentToken } from "@comp/core/auth/agent-token";
import { createMemoryKv } from "@comp/core/kv";
import { memoryAdapter } from "better-auth/adapters/memory";
import { Effect, ManagedRuntime, Option } from "effect";
import { TestClock } from "effect/testing";
import { agentClaimsWith, oauthCheckWith } from "./auth-adapter.ts";
import { authorizeMcpWith, type McpGuardDeps } from "./mcp-guard.ts";
import type { McpVerdict, ProtectOptions } from "./mcp-principal.ts";

const origin = "http://localhost:3000";
const gateway = `${origin}/api/mcp`;
const secret = "s".repeat(40);

const TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "workspace",
  "member",
  "invitation",
  "jwks",
  "oauthClient",
  "oauthResource",
  "oauthClientResource",
  "oauthRefreshToken",
  "oauthAccessToken",
  "oauthConsent",
  "oauthClientAssertion",
];

/** better-auth with the gateway's MCP plugin, on an in-memory database. */
const auth = createAuth({
  database: memoryAdapter(Object.fromEntries(TABLES.map((table) => [table, []]))),
  kv: createMemoryKv(),
  secret: "t".repeat(40),
  baseURL: origin,
  trustedOrigins: [origin],
  google: { clientId: "id", clientSecret: "secret" },
  mcp: {
    resource: gateway,
    loginPage: `${origin}/sign-in`,
    consentPage: `${origin}/settings/connections`,
    agentCallbackPrefix: "http://localhost:3002/eve/v1/connections/connections/callback/",
  },
});

const members = new Set(["ws_a:user_1"]);

/** The guard as the Auth layer builds it; `overrides` stand in for better-auth's OAuth check. */
function setup(overrides: Partial<McpGuardDeps> = {}) {
  const runtime = ManagedRuntime.make(TestClock.layer());

  const authorize = authorizeMcpWith({
    verifyOAuth: oauthCheckWith(auth, gateway),
    agentClaims: agentClaimsWith(Option.some(secret)),
    isMember: (workspaceId, userId) => Effect.succeed(members.has(`${workspaceId}:${userId}`)),
    ...overrides,
  });

  return {
    check: (token: string | null, options?: ProtectOptions) =>
      runtime.runPromise(
        authorize(
          new Request(gateway, {
            method: "POST",
            headers: token === null ? {} : { authorization: `Bearer ${token}` },
          }),
          options,
        ),
      ),
    advance: (ms: number) => runtime.runPromise(TestClock.adjust(ms)),
  };
}

/** A refusal as the client reads it. */
async function refusal(verdict: McpVerdict) {
  if (verdict.passed) throw new Error("expected a refusal");

  const { response } = verdict;

  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    challenge: response.headers.get("www-authenticate"),
    exposes: response.headers.get("access-control-expose-headers"),
    body: await response.text(),
  };
}

const invalidToken = (status: number) => ({
  status,
  contentType: "application/json;charset=utf-8",
  challenge: null,
  exposes: null,
  body: '{"error":"invalid_token"}',
});

const step = {
  runId: "wfr_1",
  nodeKey: "load",
  itemIndex: null,
  attempt: 1,
  grants: [],
  preview: false,
};

describe("the MCP gateway's guard", () => {
  test("a request without a token gets the RFC 9728 challenge that starts the sign-in", async () => {
    expect(await refusal(await setup().check(null))).toEqual({
      status: 401,
      contentType: "application/json",
      challenge: `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`,
      exposes: "WWW-Authenticate",
      body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"missing authorization header"},"id":null}',
    });
  });

  test("an OAuth token better-auth cannot verify gets its invalid_token challenge", async () => {
    expect(await refusal(await setup().check("abc"))).toEqual({
      status: 401,
      contentType: "application/json",
      challenge: `Bearer error="invalid_token", error_description="no token payload", resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`,
      exposes: "WWW-Authenticate",
      body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"no token payload"},"id":null}',
    });
  });

  test("the step gateway refuses a request without a step token, without a challenge", async () => {
    expect(await refusal(await setup().check(null, { steps: true }))).toEqual(invalidToken(401));
  });

  test("an OAuth token minted without a workspace is refused with a 403", async () => {
    const { check } = setup({
      verifyOAuth: () => Effect.succeed({ verified: true, claims: { sub: "user_1" } }),
    });

    expect(await refusal(await check("eyJ.oauth.token"))).toEqual(invalidToken(403));
  });

  test("a verified OAuth token gives its user and workspace", async () => {
    const { check } = setup({
      verifyOAuth: () =>
        Effect.succeed({ verified: true, claims: { sub: "user_1", workspace_id: "ws_a" } }),
    });

    expect(await check("eyJ.oauth.token")).toEqual({
      passed: true,
      principal: { userId: "user_1", workspaceId: "ws_a" },
    });
  });

  test("a valid chat token gives its member, workspace and origin", async () => {
    const token = await mintAgentToken(
      secret,
      {
        userId: "user_1",
        workspaceId: "ws_a",
        origin: "research",
        record: { kind: "contact", id: "ctc_1" },
      },
      0,
    );

    expect(await setup().check(token)).toEqual({
      passed: true,
      principal: {
        userId: "user_1",
        workspaceId: "ws_a",
        record: { kind: "contact", id: "ctc_1" },
        agentOrigin: "research",
        origin: "research",
        step: undefined,
      },
    });
  });

  test("a step token reaches the step gateway only", async () => {
    const token = await mintAgentToken(
      secret,
      { userId: "user_1", workspaceId: "ws_a", origin: "workflow", step },
      0,
    );

    const { check } = setup();

    expect(await refusal(await check(token))).toEqual(invalidToken(403));
    expect(await refusal(await check(token, { editor: true }))).toEqual(invalidToken(403));
    expect(await check(token, { steps: true })).toMatchObject({
      passed: true,
      principal: { userId: "user_1", workspaceId: "ws_a", step },
    });
  });

  test("an editor token reaches the editor routes only", async () => {
    const token = await mintAgentToken(
      secret,
      {
        userId: "user_1",
        workspaceId: "ws_a",
        origin: "workflow-editor",
        record: { kind: "workflow", id: "wfk_1" },
      },
      0,
    );

    const { check } = setup();

    expect(await refusal(await check(token))).toEqual(invalidToken(403));
    expect(await check(token, { editor: true })).toMatchObject({
      passed: true,
      principal: { agentOrigin: "workflow-editor", record: { kind: "workflow", id: "wfk_1" } },
    });
  });

  test("a chat token on the step or editor routes is refused with a 403", async () => {
    const token = await mintAgentToken(secret, { userId: "user_1", workspaceId: "ws_a" }, 0);
    const { check } = setup();

    expect(await refusal(await check(token, { steps: true }))).toEqual(invalidToken(403));
    expect(await refusal(await check(token, { editor: true }))).toEqual(invalidToken(403));
  });

  test("an agent token of a removed member, a forged or an expired one is refused with a 401", async () => {
    const removed = await mintAgentToken(secret, { userId: "user_2", workspaceId: "ws_a" }, 0);

    const forged = await mintAgentToken(
      "f".repeat(40),
      { userId: "user_1", workspaceId: "ws_a" },
      0,
    );

    const valid = await mintAgentToken(secret, { userId: "user_1", workspaceId: "ws_a" }, 0);
    const { check, advance } = setup();

    expect(await refusal(await check(removed))).toEqual(invalidToken(401));
    expect(await refusal(await check(forged))).toEqual(invalidToken(401));

    await advance(AGENT_TOKEN_TTL_MS + 1);

    expect(await refusal(await check(valid))).toEqual(invalidToken(401));
  });

  test("without the shared secret no agent token passes", async () => {
    const token = await mintAgentToken(secret, { userId: "user_1", workspaceId: "ws_a" }, 0);
    const { check } = setup({ agentClaims: agentClaimsWith(Option.none()) });

    expect(await refusal(await check(token))).toEqual(invalidToken(401));
  });
});
