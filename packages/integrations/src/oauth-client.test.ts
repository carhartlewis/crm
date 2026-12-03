import { describe, expect, test } from "bun:test";
import { integrationById, type OAuthConnect } from "./catalog.ts";
import {
  exchangeOAuthCode,
  oauthAuthorizeUrl,
  refreshOAuthTokens,
  tokensExpired,
} from "./oauth-client.ts";

function connectOf(id: string): OAuthConnect {
  const connect = integrationById(id)?.connect;

  if (connect?.kind !== "oauth") throw new Error(`${id} is not an oauth entry`);

  return connect;
}

const slack = connectOf("slack");
const google = connectOf("google-workspace");
const client = { id: "client-1", secret: "secret-1" };
const now = new Date("2026-12-03T10:00:00Z");
const redirect = "https://api.example/api/connections/callback";

/** A token endpoint's JSON answer. */
interface TokenBody {
  readonly ok?: boolean;
  readonly access_token?: string;
  readonly refresh_token?: string;
  readonly expires_in?: number;
  readonly error?: string;
  readonly team?: { readonly id: string };
  readonly authed_user?: { readonly id: string };
}

function answering(body: TokenBody, status = 200) {
  const requests: { url: string; body: URLSearchParams }[] = [];

  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), body: new URLSearchParams(String(init?.body ?? "")) });

    return Response.json(body, { status });
  };

  return { requests, fetchFn };
}

describe("oauth entries (spec 9.1.1)", () => {
  test("Slack asks for its bot scopes, comma-separated", () => {
    const url = oauthAuthorizeUrl(slack, client, redirect, "state-1");

    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("scope")).toBe("chat:write,im:history,files:write");
    expect(url.searchParams.get("state")).toBe("state-1");
  });

  test("Google asks for its admin read scopes and a refresh token", () => {
    const url = oauthAuthorizeUrl(google, client, redirect, "state-2");

    expect(url.searchParams.get("scope")?.split(" ")).toEqual([...google.scopes]);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  test("a Slack install gives the bot token, the team and the installer", async () => {
    const { fetchFn, requests } = answering({
      ok: true,
      access_token: "xoxb-1",
      team: { id: "T1" },
      authed_user: { id: "U1" },
    });

    const grant = await exchangeOAuthCode(slack, client, redirect, "code-1", fetchFn, now);

    expect(grant).toEqual({
      tokens: {
        access_token: "xoxb-1",
        refresh_token: undefined,
        expires_at: undefined,
        scope: undefined,
        token_type: "bot",
      },
      accountKey: "T1",
      slackUserId: "U1",
    });
    expect(requests[0]?.body.get("client_secret")).toBe("secret-1");
    expect(requests[0]?.body.get("redirect_uri")).toBe(redirect);
  });

  test("a refused code throws", async () => {
    await expect(
      exchangeOAuthCode(slack, client, redirect, "x", answering({ ok: false }).fetchFn, now),
    ).rejects.toThrow("Slack refused");
    await expect(
      exchangeOAuthCode(google, client, redirect, "x", answering({}, 400).fetchFn, now),
    ).rejects.toThrow();
  });

  test("Google tokens expire and refresh; a refused refresh needs a reconnect", async () => {
    const grant = await exchangeOAuthCode(
      google,
      client,
      redirect,
      "code",
      answering({ access_token: "a1", refresh_token: "r1", expires_in: 3600 }).fetchFn,
      now,
    );

    expect(grant.tokens.expires_at).toBe(now.getTime() + 3_600_000);
    expect(tokensExpired(grant.tokens, now)).toBe(false);
    expect(tokensExpired(grant.tokens, new Date(now.getTime() + 3_590_000))).toBe(true);

    const renewed = await refreshOAuthTokens(
      google,
      client,
      grant.tokens,
      answering({ access_token: "a2", expires_in: 3600 }).fetchFn,
      now,
      "google-workspace",
    );

    expect(renewed).toMatchObject({ access_token: "a2", refresh_token: "r1" });

    await expect(
      refreshOAuthTokens(
        google,
        client,
        grant.tokens,
        answering({ error: "invalid_grant" }, 400).fetchFn,
        now,
        "google-workspace",
      ),
    ).rejects.toMatchObject({ name: "ReconnectRequired" });
  });
});
