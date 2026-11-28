import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  authorizationUrl,
  codeChallengeS256,
  createCodeVerifier,
  createGoogleOAuth,
  createState,
  type FetchLike,
  GMAIL_CONNECT_SCOPES,
  GoogleOAuthError,
  GOOGLE_SCOPES,
  GOOGLE_TOKEN_ENDPOINT,
  mailAccess,
  parseGrantedScopes,
  readAuthorizationCallback,
  readIdToken,
} from "./google-oauth.ts";

const CLIENT_ID = "client-1.apps.googleusercontent.com";
const NOW = Date.UTC(2026, 10, 28, 9, 0, 0);

interface Seen {
  readonly url: string;
  readonly body: URLSearchParams;
}

function fakeFetch(answer: (seen: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];

  const fetch: FetchLike = async (input, init) => {
    const request = { url: String(input), body: new URLSearchParams(String(init?.body ?? "")) };

    seen.push(request);

    return answer(request);
  };

  return { fetch, seen };
}

interface Claims {
  readonly iss: string;
  readonly aud: string;
  readonly sub: string;
  readonly exp: number;
  readonly email?: string;
  readonly email_verified?: boolean | string;
  readonly hd?: string;
}

function jwtPart(value: Claims | { readonly alg: string }) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function idToken(claims: Claims) {
  return `${jwtPart({ alg: "RS256" })}.${jwtPart(claims)}.signature`;
}

const validClaims: Claims = {
  iss: "https://accounts.google.com",
  aud: CLIENT_ID,
  sub: "1234567890",
  exp: NOW / 1000 + 3600,
  email: "Ada@Example.com",
  email_verified: true,
  hd: "example.com",
};

function oauth(answer: (seen: Seen) => Response | Promise<Response>) {
  const fake = fakeFetch(answer);

  return {
    ...fake,
    client: createGoogleOAuth({
      clientId: CLIENT_ID,
      clientSecret: "secret-1",
      redirectUri: "http://localhost:3001/api/connections/callback",
      fetch: fake.fetch,
      now: () => NOW,
    }),
  };
}

async function reasonFor(answer: () => Response | Promise<Response>) {
  return (await Effect.runPromise(Effect.flip(oauth(answer).client.refresh("r")))).reason;
}

describe("PKCE and state", () => {
  test("the S256 challenge matches RFC 7636 appendix B", () => {
    expect(codeChallengeS256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  test("a verifier is 43 base64url characters from 32 random bytes", () => {
    const verifier = createCodeVerifier((length) => new Uint8Array(length).fill(255));

    expect(verifier).toHaveLength(43);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(createCodeVerifier()).not.toBe(createCodeVerifier());
  });

  test("state values differ", () => {
    expect(createState()).not.toBe(createState());
  });
});

describe("authorizationUrl", () => {
  const base = {
    clientId: CLIENT_ID,
    redirectUri: "http://localhost:3001/api/connections/callback",
    state: "state-1",
    codeChallenge: "challenge-1",
  };

  test("asks for offline access, incremental grants, PKCE S256 and consent", () => {
    const url = new URL(authorizationUrl(base));

    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: base.redirectUri,
      response_type: "code",
      scope: GMAIL_CONNECT_SCOPES.join(" "),
      state: "state-1",
      code_challenge: "challenge-1",
      code_challenge_method: "S256",
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: "consent",
    });
  });

  test("passes prompt, login hint and hosted domain, and drops repeated scopes", () => {
    const url = new URL(
      authorizationUrl({
        ...base,
        scopes: ["openid", "openid", GOOGLE_SCOPES.gmailSend],
        prompt: ["select_account", "consent"],
        loginHint: "ada@example.com",
        hostedDomain: "example.com",
      }),
    );

    expect(url.searchParams.get("scope")).toBe(`openid ${GOOGLE_SCOPES.gmailSend}`);
    expect(url.searchParams.get("prompt")).toBe("select_account consent");
    expect(url.searchParams.get("login_hint")).toBe("ada@example.com");
    expect(url.searchParams.get("hd")).toBe("example.com");
  });

  test("prompt none stands alone, and an empty prompt list leaves it out", () => {
    expect(new URL(authorizationUrl({ ...base, prompt: "none" })).searchParams.get("prompt")).toBe(
      "none",
    );
    expect(new URL(authorizationUrl({ ...base, prompt: [] })).searchParams.has("prompt")).toBe(
      false,
    );
  });
});

describe("readAuthorizationCallback", () => {
  test("reads the code, state and granted scopes", () => {
    const callback = readAuthorizationCallback(
      `http://localhost:3001/cb?code=c1&state=s1&scope=${encodeURIComponent(`openid ${GOOGLE_SCOPES.gmailSend}`)}`,
    );

    expect(callback?.kind).toBe("code");

    if (callback?.kind !== "code") return;

    expect(callback.code).toBe("c1");
    expect(callback.state).toBe("s1");
    expect(mailAccess(callback.grantedScopes)).toBe("send");
  });

  test("reads a refusal and ignores a query with neither", () => {
    expect(readAuthorizationCallback(new URLSearchParams("error=access_denied&state=s1"))).toEqual({
      kind: "error",
      error: "access_denied",
      state: "s1",
    });
    expect(readAuthorizationCallback(new URLSearchParams("code=c1"))).toBeNull();
  });
});

describe("parseGrantedScopes", () => {
  test("send and read with the identity", () => {
    const granted = parseGrantedScopes(
      `openid ${GOOGLE_SCOPES.userinfoEmail} ${GOOGLE_SCOPES.gmailSend} ${GOOGLE_SCOPES.gmailReadonly}`,
    );

    expect(granted).toMatchObject({ send: true, read: true, email: true, openid: true });
    expect(mailAccess(granted)).toBe("send_and_read");
  });

  test("granular consent that drops gmail.readonly leaves send only", () => {
    const granted = parseGrantedScopes(`openid email ${GOOGLE_SCOPES.gmailSend}`);

    expect(granted.read).toBe(false);
    expect(mailAccess(granted)).toBe("send");
  });

  test("broader scopes imply send and read", () => {
    expect(mailAccess(parseGrantedScopes(GOOGLE_SCOPES.gmailModify))).toBe("send_and_read");
    expect(mailAccess(parseGrantedScopes(GOOGLE_SCOPES.mailFull))).toBe("send_and_read");
    expect(mailAccess(parseGrantedScopes(GOOGLE_SCOPES.gmailCompose))).toBe("send");
    expect(mailAccess(parseGrantedScopes(GOOGLE_SCOPES.gmailReadonly))).toBe("read");
    expect(mailAccess(parseGrantedScopes(""))).toBe("none");
  });

  test("drops repeated scopes and extra spaces", () => {
    expect(parseGrantedScopes("  openid   openid email ").scopes).toEqual(["openid", "email"]);
  });
});

describe("readIdToken", () => {
  const options = { clientId: CLIENT_ID, now: NOW };

  test("reads sub, a lowercased email and the hosted domain", () => {
    expect(readIdToken(idToken(validClaims), options)).toEqual({
      sub: "1234567890",
      email: "ada@example.com",
      emailVerified: true,
      hostedDomain: "example.com",
    });
  });

  test("accepts email_verified as a string and no hd for consumer accounts", () => {
    const { hd: _hd, ...consumer } = validClaims;

    expect(
      readIdToken(
        idToken({ ...consumer, email_verified: "true", iss: "accounts.google.com" }),
        options,
      ),
    ).toMatchObject({ emailVerified: true, hostedDomain: null });
  });

  test("refuses another audience, another issuer, an expired token and garbage", () => {
    expect(readIdToken(idToken({ ...validClaims, aud: "other" }), options)).toBeNull();
    expect(
      readIdToken(idToken({ ...validClaims, iss: "https://evil.example" }), options),
    ).toBeNull();
    expect(readIdToken(idToken({ ...validClaims, exp: NOW / 1000 - 120 }), options)).toBeNull();
    expect(readIdToken("not-a-jwt", options)).toBeNull();
    expect(readIdToken("a.bm90IGpzb24.c", options)).toBeNull();
  });
});

describe("token endpoint", () => {
  const tokenBody = {
    access_token: "ya29.access",
    expires_in: 3599,
    token_type: "Bearer",
    refresh_token: "1//refresh",
    scope: `openid ${GOOGLE_SCOPES.userinfoEmail} ${GOOGLE_SCOPES.gmailSend}`,
    id_token: idToken(validClaims),
  };

  test("exchangeCode posts the code, verifier and client, and reads the tokens", async () => {
    const { client, seen } = oauth(() => Response.json(tokenBody));

    const tokens = await Effect.runPromise(
      client.exchangeCode({ code: "code-1", codeVerifier: "verifier-1" }),
    );

    expect(seen[0]?.url).toBe(GOOGLE_TOKEN_ENDPOINT);
    expect(Object.fromEntries(seen[0]?.body ?? [])).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      code_verifier: "verifier-1",
      redirect_uri: "http://localhost:3001/api/connections/callback",
      client_id: CLIENT_ID,
      client_secret: "secret-1",
    });
    expect(tokens).toEqual({
      accessToken: "ya29.access",
      expiresAt: NOW + 3_599_000,
      refreshToken: "1//refresh",
      refreshTokenExpiresAt: null,
      grantedScopes: parseGrantedScopes(tokenBody.scope),
      identity: {
        sub: "1234567890",
        email: "ada@example.com",
        emailVerified: true,
        hostedDomain: "example.com",
      },
    });
  });

  test("refresh without a new refresh token returns null for it", async () => {
    const { client, seen } = oauth(() =>
      Response.json({ access_token: "ya29.new", expires_in: 3600, refresh_token_expires_in: 600 }),
    );

    const tokens = await Effect.runPromise(client.refresh("1//refresh"));

    expect(seen[0]?.body.get("grant_type")).toBe("refresh_token");
    expect(seen[0]?.body.get("refresh_token")).toBe("1//refresh");
    expect(tokens.refreshToken).toBeNull();
    expect(tokens.refreshTokenExpiresAt).toBe(NOW + 600_000);
    expect(tokens.identity).toBeNull();
  });

  test("invalid_grant means the person must reconnect", async () => {
    const { client } = oauth(() =>
      Response.json(
        { error: "invalid_grant", error_description: "Token has been expired or revoked." },
        { status: 400 },
      ),
    );

    const error = await Effect.runPromise(Effect.flip(client.refresh("1//old")));

    expect(error).toBeInstanceOf(GoogleOAuthError);
    expect(error.reason).toBe("invalid_grant");
    expect(error.message).toBe("invalid_grant: Token has been expired or revoked.");
  });

  test("maps a refused client, rate limits, server errors, network errors and bad bodies", async () => {
    expect(await reasonFor(() => Response.json({ error: "invalid_client" }, { status: 401 }))).toBe(
      "invalid_client",
    );
    expect(await reasonFor(() => new Response("slow down", { status: 429 }))).toBe("rate_limited");
    expect(await reasonFor(() => new Response("oops", { status: 503 }))).toBe("upstream");
    expect(await reasonFor(() => Promise.reject(new Error("offline")))).toBe("upstream");
    expect(await reasonFor(() => Response.json({ token: "no" }))).toBe("malformed");
    expect(await reasonFor(() => Response.json({ error: "invalid_scope" }, { status: 400 }))).toBe(
      "invalid_request",
    );
  });

  test("an id_token for another client fails as malformed, not as a missing identity", async () => {
    expect(
      await reasonFor(() =>
        Response.json({ ...tokenBody, id_token: idToken({ ...validClaims, aud: "other" }) }),
      ),
    ).toBe("malformed");
  });

  test("revoke posts the token and treats an already invalid token as done", async () => {
    const ok = oauth(() => new Response("{}"));

    await Effect.runPromise(ok.client.revoke("1//refresh"));
    expect(ok.seen[0]?.url).toBe("https://oauth2.googleapis.com/revoke");
    expect(ok.seen[0]?.body.get("token")).toBe("1//refresh");

    const gone = oauth(() =>
      Response.json(
        { error: "invalid_token", error_description: "Token expired or revoked" },
        { status: 400 },
      ),
    );

    await Effect.runPromise(gone.client.revoke("1//refresh"));

    const down = oauth(() => new Response("down", { status: 500 }));
    const error = await Effect.runPromise(Effect.flip(down.client.revoke("1//refresh")));

    expect(error.reason).toBe("upstream");
  });

  test("authorizationUrl fills in the client id and redirect URI", () => {
    const { client } = oauth(() => new Response());
    const url = new URL(client.authorizationUrl({ state: "s", codeChallenge: "c" }));

    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3001/api/connections/callback",
    );
  });
});
