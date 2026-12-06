import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createGoogleAdminClient, type GoogleAdminClient } from "./client.ts";
import { googleWorkspaceTools } from "./tools.ts";

const users = [
  {
    id: "g1",
    primaryEmail: "ana@acme.test",
    name: { fullName: "Ana" },
    isEnrolledIn2Sv: true,
    isEnforcedIn2Sv: false,
  },
  { id: "g2", primaryEmail: "bo@acme.test", isAdmin: true },
];

const fakeClient: GoogleAdminClient = {
  listUsers: async () => ({ users, nextPageToken: "next" }),
  getUser: async (key) =>
    users.find((user) => user.id === key || user.primaryEmail === key) ?? null,
  listRoles: async () => [
    { roleId: "r1", roleName: "_SEED_ADMIN_ROLE", isSuperAdminRole: true, isSystemRole: true },
    { roleId: "r2", roleName: "Help desk" },
  ],
  listRoleAssignments: async ({ userKey }) =>
    [
      { roleAssignmentId: "a1", roleId: "r1", assignedTo: "g2", scopeType: "CUSTOMER" },
      { roleAssignmentId: "a2", roleId: "r2", assignedTo: "g1", scopeType: "CUSTOMER" },
    ].filter((assignment) => !userKey || assignment.assignedTo === userKey),
};

const tool = (name: string) => {
  const found = googleWorkspaceTools(fakeClient).find((entry) => entry.tool.name === name);

  if (!found) throw new Error(`No tool ${name}`);

  return {
    tool: found.tool,
    call: (args: Record<string, string>) => Effect.runPromise(found.call(args)),
  };
};

const json = async (name: string, args: Record<string, string> = {}) => {
  const [part] = (await tool(name).call(args)).content;

  return JSON.parse(part?.type === "text" ? part.text : "null");
};

describe("Google Workspace tools (spec 9.1.4)", () => {
  test("every tool is a read", () => {
    for (const entry of googleWorkspaceTools(fakeClient))
      expect(entry.tool.annotations?.readOnlyHint).toBe(true);
  });

  test("list_users answers each user's 2-step verification state", async () => {
    expect(await json("list_users")).toMatchObject({
      users: [
        { email: "ana@acme.test", two_step_enrolled: true, two_step_enforced: false },
        { email: "bo@acme.test", super_admin: true, two_step_enrolled: false },
      ],
      next_page_token: "next",
    });
  });

  test("list_admin_roles names each role's holders", async () => {
    expect(await json("list_admin_roles")).toEqual({
      roles: [
        {
          id: "r1",
          name: "_SEED_ADMIN_ROLE",
          super_admin: true,
          system: true,
          holders: [{ id: "g2", email: "bo@acme.test" }],
        },
        {
          id: "r2",
          name: "Help desk",
          super_admin: false,
          system: false,
          holders: [{ id: "g1", email: "ana@acme.test" }],
        },
      ],
    });
  });

  test("get_user_admin_roles reads one user's roles; an unknown user is a tool error", async () => {
    expect(await json("get_user_admin_roles", { user: "ana@acme.test" })).toMatchObject({
      user: { email: "ana@acme.test" },
      roles: [{ id: "r2", name: "Help desk", super_admin: false }],
    });
    expect((await tool("get_user_admin_roles").call({ user: "nobody@acme.test" })).isError).toBe(
      true,
    );
    expect((await tool("get_user_admin_roles").call({})).isError).toBe(true);
  });
});

describe("the Directory API client", () => {
  test("asks for the customer's users with the token, and pages roles", async () => {
    const urls: URL[] = [];
    const tokens: string[] = [];

    const client = createGoogleAdminClient({
      token: async () => "access-1",
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);

        urls.push(url);
        tokens.push(new Headers(init?.headers).get("authorization") ?? "");

        if (url.pathname.endsWith("/roles"))
          return Response.json(
            url.searchParams.get("pageToken")
              ? { items: [{ roleId: "r2", roleName: "Two" }] }
              : { items: [{ roleId: "r1", roleName: "One" }], nextPageToken: "p2" },
          );

        return Response.json({ users: [users[0]] });
      },
    });

    expect((await client.listUsers({ query: "isEnrolledIn2Sv=false" })).users).toHaveLength(1);
    expect(urls[0]?.searchParams.get("customer")).toBe("my_customer");
    expect(urls[0]?.searchParams.get("query")).toBe("isEnrolledIn2Sv=false");
    expect((await client.listRoles()).map((role) => role.roleId)).toEqual(["r1", "r2"]);
    expect(new Set(tokens)).toEqual(new Set(["Bearer access-1"]));
  });

  test("a refused token is a reconnect; a missing user is null", async () => {
    const status = { value: 401 };

    const client = createGoogleAdminClient({
      token: async () => "t",
      fetch: async () => new Response("{}", { status: status.value }),
    });

    await expect(client.listUsers({})).rejects.toMatchObject({ name: "ReconnectRequired" });

    status.value = 404;
    expect(await client.getUser("nobody")).toBeNull();
  });
});
