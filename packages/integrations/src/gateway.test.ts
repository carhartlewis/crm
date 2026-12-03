import { describe, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";
import type { Access } from "./access.ts";
import { fakeIntegration, fakeUpstream } from "./fake-upstream.ts";
import {
  createGateway,
  type Gateway,
  type LocalTool,
  type McpGatewayConnection,
  type NativeGatewayConnection,
} from "./gateway.ts";
import { connectionAuth, type Credentials } from "./oauth.ts";

const config = { redirectUrl: "https://comp.example/api/connections/callback", clientName: "CRM" };

const issuer = "https://auth.notes.example";

const signedIn: Credentials = {
  client: { client_id: "registered-client", issuer },
  tokens: { access_token: "access-1", token_type: "Bearer", refresh_token: "refresh-1", issuer },
};

function notesConnection(
  access: Access,
  auth: McpGatewayConnection["auth"],
  extra: Partial<McpGatewayConnection> = {},
): McpGatewayConnection {
  return {
    id: "cnx_notes",
    key: "notes",
    name: fakeIntegration.name,
    source: "mcp",
    mcpUrl: fakeIntegration.connect.mcpUrl,
    access,
    auth,
    ...extra,
  };
}

function setup(access: Access, credentials: Credentials = signedIn, withLocal = false) {
  const upstream = fakeUpstream();
  const errors: string[] = [];
  const saved: Credentials[] = [];
  const lost: string[] = [];

  const auth = () =>
    connectionAuth(
      fakeIntegration,
      { ...config, fetch: upstream.fetch },
      credentials,
      async (next) => {
        saved.push(next);
      },
    );

  const gateway = createGateway<{ userId: string }>({
    fetch: upstream.fetch,
    local: ({ userId }) =>
      withLocal
        ? [
            {
              tool: {
                name: "comp__whoami",
                description: "The caller.",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
              },
              call: async () => ({ content: [{ type: "text", text: userId }] }),
            },
          ]
        : [],
    onError: (_error, key) => errors.push(key),
    connections: async ({ userId }) =>
      userId === "user-1"
        ? [notesConnection(access, auth(), { lost: () => lost.push("cnx_notes") })]
        : [],
  });

  async function connect(userId = "user-1") {
    return agentOf(gateway, { userId });
  }

  return { upstream, errors, saved, lost, connect };
}

async function agentOf<P>(gateway: Gateway<P>, principal: P) {
  const client = new Client({ name: "agent", version: "1.0.0" });

  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://comp.example/api/mcp"), {
      fetch: (input, init) => gateway.fetch(new Request(input, init), principal),
    }),
  );

  return client;
}

describe("gateway", () => {
  test("read access lists only the server's read-only tools, prefixed with the app", async () => {
    const { connect } = setup("read");
    const client = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(["notes__search_notes"]);
  });

  test("write access lists every tool", async () => {
    const { connect } = setup("write");
    const client = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      "notes__delete_note",
      "notes__search_notes",
      "notes__share_note",
    ]);
  });

  test("keeps the server's annotations, so the agent sees a send that leaves the CRM", async () => {
    const { connect } = setup("write");
    const client = await connect();

    const { tools } = await client.listTools();

    expect(tools.find((tool) => tool.name === "notes__share_note")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    });
  });

  test("calls the upstream tool with the caller's arguments", async () => {
    const { connect, upstream } = setup("read");
    const client = await connect();

    const result = await client.callTool({
      name: "notes__search_notes",
      arguments: { query: "acme" },
    });

    expect(result.content).toEqual([{ type: "text", text: "found acme" }]);
    expect(upstream.calls).toEqual(["search_notes:acme"]);
  });

  test("refuses a write tool on a read-only connection without calling it", async () => {
    const { connect, upstream } = setup("read");
    const client = await connect();

    const result = await client.callTool({ name: "notes__delete_note", arguments: { id: "1" } });

    expect(result.isError).toBe(true);
    expect(upstream.calls).toEqual([]);
  });

  test("shows a caller nothing from another user's connections", async () => {
    const { connect } = setup("write");
    const client = await connect("user-2");

    expect((await client.listTools()).tools).toEqual([]);
  });

  test("refreshes an expired token and saves the new one", async () => {
    const { connect, saved, upstream } = setup("read", {
      ...signedIn,
      tokens: { access_token: "expired", token_type: "Bearer", refresh_token: "refresh-1", issuer },
    });

    const client = await connect();

    const { tools } = await client.listTools();

    expect(tools).toHaveLength(1);
    expect(upstream.tokenRequests.map((params) => params.get("grant_type"))).toEqual([
      "refresh_token",
    ]);
    expect(saved.at(-1)?.tokens?.access_token).toBe("access-1");
  });

  test("leaves out an app whose grant is gone, reports it lost, and says to reconnect", async () => {
    const { connect, errors, lost } = setup("read", {
      ...signedIn,
      tokens: { access_token: "expired", token_type: "Bearer", refresh_token: "revoked", issuer },
    });

    const client = await connect();

    expect((await client.listTools()).tools).toEqual([]);
    expect(errors).toEqual(["notes"]);

    const result = await client.callTool({
      name: "notes__search_notes",
      arguments: { query: "a" },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("connected again");
    expect(lost.length).toBeGreaterThan(0);
    expect(new Set(lost)).toEqual(new Set(["cnx_notes"]));
  });

  test("lists the host's own tools first and runs them as the caller", async () => {
    const client = await setup("read", signedIn, true).connect("user-2");
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(["comp__whoami"]);
    expect(await client.callTool({ name: "comp__whoami" })).toMatchObject({
      content: [{ type: "text", text: "user-2" }],
    });
  });

  test("prefixes a second account of the same app with its own key", async () => {
    const upstream = fakeUpstream();

    const auth = () =>
      connectionAuth(
        fakeIntegration,
        { ...config, fetch: upstream.fetch },
        signedIn,
        async () => {},
      );

    const gateway = createGateway<{ userId: string }>({
      fetch: upstream.fetch,
      connections: async () => [
        notesConnection("read", auth()),
        notesConnection("read", auth(), { id: "cnx_notes_2", key: "notes-2" }),
      ],
    });

    const client = await agentOf(gateway, { userId: "user-1" });

    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "notes__search_notes",
      "notes-2__search_notes",
    ]);

    await client.callTool({ name: "notes-2__search_notes", arguments: { query: "two" } });

    expect(upstream.calls).toEqual(["search_notes:two"]);
  });

  test("lists an MCP connection's tools from its cache once it is filled", async () => {
    const upstream = fakeUpstream();
    let cached: readonly Tool[] | null = null;
    let upstreamLists = 0;

    const countingFetch: typeof upstream.fetch = async (input, init) => {
      const body = String(init?.body ?? "");

      if (body.includes('"tools/list"')) upstreamLists += 1;

      return upstream.fetch(input, init);
    };

    const gateway = createGateway<{ userId: string }>({
      fetch: countingFetch,
      connections: async () => [
        notesConnection(
          "write",
          connectionAuth(
            fakeIntegration,
            { ...config, fetch: countingFetch },
            signedIn,
            async () => {},
          ),
          {
            cache: {
              get: async () => cached,
              set: async (tools) => {
                cached = tools;
              },
            },
          },
        ),
      ],
    });

    await (await agentOf(gateway, { userId: "user-1" })).listTools();
    const second = await (await agentOf(gateway, { userId: "user-1" })).listTools();

    expect(upstreamLists).toBe(1);
    expect(second.tools).toHaveLength(3);
  });

  test("serves native tools under the key, narrowed to the connection's access", async () => {
    const calls: string[] = [];

    const tool = (name: string, readOnly: boolean): LocalTool => ({
      tool: {
        name,
        description: name,
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: readOnly },
      },
      call: async () => {
        calls.push(name);

        return { content: [{ type: "text", text: name }] };
      },
    });

    const native = (access: Access): NativeGatewayConnection => ({
      id: "cnx_gw",
      key: "google-workspace",
      name: "Google Workspace",
      source: "native",
      access,
      tools: [tool("list_users", true), tool("suspend_user", false)],
    });

    const gateway = createGateway<{ userId: string }>({
      connections: async () => [native("read")],
    });

    const client = await agentOf(gateway, { userId: "user-1" });

    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([
      "google-workspace__list_users",
    ]);
    expect((await client.callTool({ name: "google-workspace__suspend_user" })).isError).toBe(true);
    expect(await client.callTool({ name: "google-workspace__list_users" })).toMatchObject({
      content: [{ type: "text", text: "list_users" }],
    });
    expect(calls).toEqual(["list_users"]);
  });
});
