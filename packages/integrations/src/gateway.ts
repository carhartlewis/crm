import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolRequestParams,
  type FetchLike,
  type OAuthClientProvider,
  type StreamableHTTPClientTransportOptions,
  type Tool,
} from "@modelcontextprotocol/client";
import { createMcpHandler, Server, type CallToolResult } from "@modelcontextprotocol/server";
import { allowsTool, type Access } from "./access.ts";

/**
 * Server-only. One MCP server in front of a caller's connections (spec 9.1.4). The agent connects
 * to this gateway, not to each app: it sees every connection's tools as `<key>__<tool>`, where the
 * key is the connection's own (the integration id, or `<integration>-<n>` for a second account),
 * already narrowed to the connection's access. Upstream tokens never leave the API.
 * Authenticating the caller is the host's job (better-auth's `requireMcpAuth`); the host passes
 * the verified principal to `fetch`.
 */

/** A connection's upstream tool list, kept by the host (Redis, 10 minutes). */
export interface ToolsCache {
  readonly get: () => Promise<readonly Tool[] | null>;
  readonly set: (tools: readonly Tool[]) => Promise<void>;
}

interface ConnectionBase {
  /** The `cnx_` id. */
  readonly id: string;
  /** The tool prefix. */
  readonly key: string;
  /** The app's name, for messages. */
  readonly name: string;
  readonly access: Access;
  /** Called when the upstream no longer accepts the stored grant (`ReconnectRequired`). */
  readonly lost?: (cause: unknown) => void;
}

/** A remote MCP server, proxied with the connection's OAuth tokens. */
export interface McpGatewayConnection extends ConnectionBase {
  readonly source: "mcp";
  readonly mcpUrl: string;
  /** Token source for the upstream server (`connectionAuth` from `./oauth`). */
  readonly auth: OAuthClientProvider;
  readonly cache?: ToolsCache;
}

/** Tools the host builds itself from the connection's credentials (`LocalTool`s, unprefixed). */
export interface NativeGatewayConnection extends ConnectionBase {
  readonly source: "native";
  readonly tools: readonly LocalTool[];
}

export type GatewayConnection = McpGatewayConnection | NativeGatewayConnection;

/**
 * A tool the host itself serves, such as Comp AI's own records (`comp__list_vendors`). It runs in
 * the host with the verified principal; no upstream is involved.
 */
export interface LocalTool {
  /** The tool as the agent lists it; its name already carries the host's prefix. */
  readonly tool: Tool;
  readonly call: (args: NonNullable<CallToolRequestParams["arguments"]>) => Promise<CallToolResult>;
}

export interface GatewayOptions<Principal> {
  /** The caller's connections, read once per MCP request. */
  readonly connections: (principal: Principal) => Promise<readonly GatewayConnection[]>;
  /** The host's own tools for this caller, listed before the apps' tools. */
  readonly local?: (principal: Principal) => readonly LocalTool[];
  readonly fetch?: FetchLike;
  /** Upstream failures, by connection key; the gateway leaves the tools out or returns an error. */
  readonly onError?: (cause: unknown, key: string) => void;
}

export interface Gateway<Principal> {
  readonly fetch: (request: Request, principal: Principal) => Promise<Response>;
  readonly close: () => Promise<void>;
}

const SEPARATOR = "__";

/** A connection's tool as the agent names it: `<key>__<tool>`. */
export function toolName(connection: { readonly key: string }, tool: string) {
  return `${connection.key}${SEPARATOR}${tool}`;
}

function splitToolName(name: string) {
  const at = name.indexOf(SEPARATOR);

  return at > 0 ? { key: name.slice(0, at), tool: name.slice(at + SEPARATOR.length) } : null;
}

/** The tool under its gateway name; builds a new object so the upstream list stays unchanged. */
function withName(tool: Tool, name: string): Tool {
  return Object.assign({}, tool, { name });
}

export function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

const isReconnect = (cause: unknown) =>
  cause instanceof Error && cause.name === "ReconnectRequired";

async function withUpstream<T>(
  connection: McpGatewayConnection,
  fetchFn: FetchLike | undefined,
  run: (client: Client) => Promise<T>,
) {
  const client = new Client({ name: "comp-connections", version: "1.0.0" });

  const transportOptions: StreamableHTTPClientTransportOptions = { authProvider: connection.auth };

  if (fetchFn) transportOptions.fetch = fetchFn;

  const transport = new StreamableHTTPClientTransport(new URL(connection.mcpUrl), transportOptions);

  try {
    await client.connect(transport);

    try {
      return await run(client);
    } finally {
      await client.close();
    }
  } catch (error) {
    if (isReconnect(error)) connection.lost?.(error);

    throw error;
  }
}

async function listAllTools(client: Client) {
  const tools: Tool[] = [];
  let cursor: string | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor.
    const page = await client.listTools(cursor ? { cursor } : {});

    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);

  return tools;
}

/**
 * A connection's tools under their own names, narrowed to its access. An MCP connection's list
 * comes from its cache when the host keeps one. Throws when the upstream fails.
 */
export async function listConnectionTools(
  connection: GatewayConnection,
  fetchFn?: FetchLike,
): Promise<readonly Tool[]> {
  if (connection.source === "native") {
    return connection.tools
      .filter((entry) => allowsTool(connection.access, entry.tool.annotations))
      .map((entry) => entry.tool);
  }

  let tools = await connection.cache?.get();

  if (!tools) {
    tools = await withUpstream(connection, fetchFn, listAllTools);
    await connection.cache?.set(tools);
  }

  return tools.filter((tool) => allowsTool(connection.access, tool.annotations));
}

/**
 * Calls one tool of a connection, by its own name. A read-only connection checks the tool's
 * annotation on every call, from the upstream itself, not only when listing.
 */
export async function callConnectionTool(
  connection: GatewayConnection,
  tool: string,
  args: CallToolRequestParams["arguments"],
  fetchFn?: FetchLike,
): Promise<CallToolResult> {
  const readOnlyRefusal = () =>
    toolError(
      `${connection.name} is connected read-only, so ${tool} is not allowed. An owner or admin can allow writes on the vendor's connection.`,
    );

  if (connection.source === "native") {
    const entry = connection.tools.find((candidate) => candidate.tool.name === tool);

    if (!entry) return toolError(`${connection.name} has no tool named ${tool}.`);

    if (!allowsTool(connection.access, entry.tool.annotations)) return readOnlyRefusal();

    return entry.call(args ?? {});
  }

  return withUpstream(connection, fetchFn, async (client) => {
    if (connection.access !== "write") {
      const listed = (await listAllTools(client)).find(({ name }) => name === tool);

      if (!listed) return toolError(`${connection.name} has no tool named ${tool}.`);

      if (!allowsTool(connection.access, listed.annotations)) return readOnlyRefusal();
    }

    const request: CallToolRequestParams = { name: tool };

    if (args) request.arguments = args;

    return client.callTool(request);
  });
}

/** The tool error a failed upstream gives the agent. Never carries the upstream's own text. */
export function upstreamFailure(connection: { readonly name: string }, cause: unknown) {
  return toolError(
    isReconnect(cause)
      ? `${connection.name} needs to be connected again. An owner or admin reconnects it on the vendor; a personal connection is reconnected in Settings → Connections.`
      : `${connection.name} could not be reached. Try again later.`,
  );
}

export function createGateway<Principal>(options: GatewayOptions<Principal>): Gateway<Principal> {
  const report = options.onError ?? (() => {});

  const handler = createMcpHandler(async ({ authInfo }) => {
    // Set by `fetch` below from the host's verified token, never from the request.
    // SAFETY: `extra.principal` is only ever written by `fetch` below, with a `Principal`.
    const principal = authInfo?.extra?.["principal"] as Principal | undefined;

    if (principal === undefined) throw new Error("Gateway request without a principal");

    const connections = await options.connections(principal);
    const local = options.local?.(principal) ?? [];

    const server = new Server(
      { name: "comp-connections", version: "1.0.0" },
      {
        capabilities: { tools: {} },
        instructions:
          "Comp AI's own tools (comp__…: frameworks, controls, tasks, people, policies, vendors, risks and memory) and tools from the vendor connections this user can use, named <connection>__<tool>. Each connection is read-only or read-write.",
      },
    );

    server.setRequestHandler("tools/list", async () => {
      const lists = await Promise.all(
        connections.map(async (connection) => {
          try {
            const tools = await listConnectionTools(connection, options.fetch);

            return tools.map((tool) => withName(tool, toolName(connection, tool.name)));
          } catch (error) {
            report(error, connection.key);

            return [];
          }
        }),
      );

      return { tools: [...local.map((entry) => entry.tool), ...lists.flat()] };
    });

    server.setRequestHandler("tools/call", async ({ params }) => {
      const own = local.find((entry) => entry.tool.name === params.name);

      if (own) {
        try {
          return await own.call(params.arguments ?? {});
        } catch (error) {
          report(error, params.name);

          return toolError(`${params.name} failed. Try again later.`);
        }
      }

      const target = splitToolName(params.name);
      const connection = target && connections.find(({ key }) => key === target.key);

      if (!target || !connection) {
        return toolError(`${params.name} is not a tool of a connected app.`);
      }

      try {
        return await callConnectionTool(connection, target.tool, params.arguments, options.fetch);
      } catch (error) {
        report(error, connection.key);

        return upstreamFailure(connection, error);
      }
    });

    return server;
  });

  return {
    fetch: (request, principal) =>
      handler.fetch(request, {
        authInfo: { token: "", clientId: "comp", scopes: [], extra: { principal } },
      }),
    close: () => handler.close(),
  };
}
