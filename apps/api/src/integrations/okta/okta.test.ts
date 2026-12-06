import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  createOktaClient,
  nextAfter,
  type OktaClient,
  oktaHost,
  OktaUnavailable,
} from "./client.ts";
import { oktaTools } from "./tools.ts";

const users = [
  {
    id: "00u1",
    status: "ACTIVE",
    lastLogin: "2026-12-01T09:00:00.000Z",
    profile: { login: "ana@acme.test", email: "ana@acme.test", firstName: "Ana", lastName: "Lee" },
  },
  { id: "00u2", status: "SUSPENDED", profile: { login: "bo@acme.test" } },
];

const fakeClient = (overrides: Partial<OktaClient> = {}): OktaClient => ({
  listUsers: async () => ({ items: users, after: "00u2" }),
  getUser: async (key) =>
    users.find((user) => user.id === key || user.profile.login === key) ?? null,
  listFactors: async (userId) =>
    userId === "00u1"
      ? [
          { id: "f1", factorType: "push", provider: "OKTA", status: "ACTIVE" },
          { id: "f2", factorType: "webauthn", provider: "FIDO", status: "ACTIVE" },
        ]
      : [],
  listUserRoles: async (userId) =>
    userId === "00u2"
      ? [{ id: "r1", type: "SUPER_ADMIN", label: "Super Administrator", status: "ACTIVE" }]
      : [],
  listAdminUserIds: async () => ["00u2"],
  listApps: async () => ({
    items: [
      { id: "0oa1", name: "github", label: "GitHub", status: "ACTIVE", signOnMode: "SAML_2_0" },
    ],
    after: null,
  }),
  ...overrides,
});

const json = async (
  client: OktaClient,
  name: string,
  args: Readonly<Record<string, string>> = {},
) => {
  const tool = oktaTools(client).find((entry) => entry.tool.name === name);

  if (!tool) throw new Error(`No tool ${name}`);

  const result = await Effect.runPromise(tool.call(args));
  const [part] = result.content;

  return { error: result.isError === true, body: part?.type === "text" ? part.text : "" };
};

describe("Okta tools (spec 9.1.4, phase 3)", () => {
  test("every tool is a read", () => {
    for (const entry of oktaTools(fakeClient())) {
      expect(entry.tool.annotations?.readOnlyHint).toBe(true);
      expect(entry.tool.annotations?.destructiveHint).toBe(false);
    }
  });

  test("list_users answers each user's status, and the next page", async () => {
    const { body } = await json(fakeClient(), "list_users");

    expect(JSON.parse(body)).toMatchObject({
      users: [
        { id: "00u1", login: "ana@acme.test", name: "Ana Lee", status: "ACTIVE" },
        { id: "00u2", status: "SUSPENDED", name: null },
      ],
      next_after: "00u2",
    });
  });

  test("get_user_mfa_factors answers the factors of one user, and refuses an unknown one", async () => {
    const { body } = await json(fakeClient(), "get_user_mfa_factors", { user: "ana@acme.test" });

    expect(JSON.parse(body).factors).toEqual([
      { id: "f1", type: "push", provider: "OKTA", status: "ACTIVE", created_at: null },
      { id: "f2", type: "webauthn", provider: "FIDO", status: "ACTIVE", created_at: null },
    ]);
    expect(await json(fakeClient(), "get_user_mfa_factors", { user: "x@acme.test" })).toMatchObject(
      { error: true },
    );
    expect(await json(fakeClient(), "get_user_mfa_factors", {})).toMatchObject({ error: true });
  });

  test("list_admin_roles names each admin with their roles", async () => {
    const { body } = await json(fakeClient(), "list_admin_roles");

    expect(JSON.parse(body)).toEqual({
      admins: [
        {
          user: expect.objectContaining({ id: "00u2", login: "bo@acme.test" }),
          roles: [
            {
              type: "SUPER_ADMIN",
              label: "Super Administrator",
              status: "ACTIVE",
              assigned_through: null,
            },
          ],
        },
      ],
      more: false,
    });
  });

  test("list_apps answers the apps and their sign-on mode", async () => {
    const { body } = await json(fakeClient(), "list_apps");

    expect(JSON.parse(body).apps).toEqual([
      {
        id: "0oa1",
        name: "github",
        label: "GitHub",
        status: "ACTIVE",
        sign_on_mode: "SAML_2_0",
        created_at: null,
      },
    ]);
  });

  test("a token without the admin role gets an answer, not a crash", async () => {
    const client = fakeClient({
      listApps: async () => {
        throw new OktaUnavailable({ status: 403 });
      },
    });

    expect(await json(client, "list_apps")).toMatchObject({ error: true });
  });
});

describe("the Okta client", () => {
  test("only an Okta org is a host", () => {
    expect(oktaHost("acme.okta.com")).toBe("acme.okta.com");
    expect(oktaHost("https://Acme.oktapreview.com/")).toBe("acme.oktapreview.com");
    expect(oktaHost("acme.okta.com.evil.test")).toBeNull();
    expect(oktaHost("169.254.169.254")).toBeNull();
    expect(oktaHost("okta.com")).toBeNull();
    expect(() => createOktaClient({ domain: "evil.test", token: "t" })).toThrow();
  });

  test("it sends the token as SSWS to the org, pages by the next link, and maps a refused token", async () => {
    const seen: string[] = [];

    const client = createOktaClient({
      domain: "acme.okta.com",
      token: "okta-token",
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));

        seen.push(`${new Headers(init?.headers).get("authorization")} ${url.host}${url.pathname}`);

        if (url.pathname === "/api/v1/apps") return new Response("", { status: 401 });

        return Response.json(users, {
          headers: {
            link: '<https://acme.okta.com/api/v1/users?limit=2>; rel="self", <https://acme.okta.com/api/v1/users?after=00u2&limit=2>; rel="next"',
          },
        });
      },
    });

    expect(await client.listUsers({ limit: 2 })).toMatchObject({ after: "00u2" });
    await expect(client.listApps({})).rejects.toMatchObject({ name: "ReconnectRequired" });
    expect(seen).toEqual([
      "SSWS okta-token acme.okta.com/api/v1/users",
      "SSWS okta-token acme.okta.com/api/v1/apps",
    ]);
    expect(nextAfter(null)).toBeNull();
  });
});
