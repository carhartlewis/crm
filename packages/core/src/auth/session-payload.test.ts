import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, test } from "bun:test";
import { type AuthDependencies, createAuth } from "@comp/core/auth";
import { createMemoryKv } from "@comp/core/kv";

const origin = "http://localhost:3000";
const secret = "test-secret-test-secret-test-secret-0123";

async function sign(value: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));

  return encodeURIComponent(`${value}.${Buffer.from(signature).toString("base64")}`);
}

/** The session the web app loads first, as `/api/auth/get-session` answers it. */
async function sessionPayload(flags: Pick<AuthDependencies, "memoryEnabled">) {
  const auth = createAuth({
    database: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
      workspace: [],
      member: [],
      invitation: [],
      jwks: [],
      oauthClient: [],
      oauthResource: [],
      oauthClientResource: [],
      oauthRefreshToken: [],
      oauthAccessToken: [],
      oauthConsent: [],
      oauthClientAssertion: [],
    }),
    kv: createMemoryKv(),
    secret,
    baseURL: origin,
    trustedOrigins: [origin],
    google: { clientId: "id", clientSecret: "secret" },
    mcp: {
      resource: `${origin}/api/mcp`,
      loginPage: `${origin}/sign-in`,
      consentPage: `${origin}/connections`,
      agentCallbackPrefix: "http://localhost:3002/eve/v1/connections/connections/callback/",
    },
    ...flags,
  });

  const context = await auth.$context;

  const user = await context.internalAdapter.createUser(
    { email: "a@example.com", name: "A", emailVerified: true },
    { method: "admin" },
  );

  const session = await context.internalAdapter.createSession(user.id, false, {
    activeOrganizationId: "ws-1",
  });

  const response = await auth.handler(
    new Request(`${origin}/api/auth/get-session`, {
      headers: { cookie: `better-auth.session_token=${await sign(session.token)}` },
    }),
  );

  const body: unknown = await response.json();

  return { user, body };
}

describe("the session payload", () => {
  test("says memory is on when the API has a memory key", async () => {
    const { user, body } = await sessionPayload({ memoryEnabled: true });

    expect(body).toMatchObject({
      memoryEnabled: true,
      user: { id: user.id },
      // The workspace the guards read still comes through.
      session: { activeOrganizationId: "ws-1" },
    });
  });

  test("says memory is off when the API has none", async () => {
    expect((await sessionPayload({})).body).toMatchObject({ memoryEnabled: false });
    expect((await sessionPayload({ memoryEnabled: false })).body).toMatchObject({
      memoryEnabled: false,
    });
  });
});
