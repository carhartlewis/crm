import type { ConnectionLostCode } from "@comp/core/compliance";
import type { Kv } from "@comp/core/kv";
import { type Integration, isMcpIntegration, toolsCapability } from "@comp/integrations";
import type { GatewayConnection, LocalTool } from "@comp/integrations/gateway";
import { connectionAuth, type Credentials } from "@comp/integrations/oauth";
import { type OAuthTokens, tokensExpired } from "@comp/integrations/oauth-client";
import type { Tool } from "@modelcontextprotocol/client";
import { DateTime, Effect, Option } from "effect";
import { googleWorkspaceTools } from "../../../integrations/google-workspace/tools.ts";
import type { StoreError } from "../../../platform/failures.ts";
import type { Runner } from "../../../platform/runtime.ts";
import { toLocalTools } from "../../comp-tools/agent-tool.ts";
import type { ConnectionSettingsService } from "../connection-settings.ts";
import type { Resolved } from "../connections-access.ts";
import { kvGet, kvSet } from "../connections-kv-adapter.ts";
import { decodeTools, TOOLS_CACHE_SECONDS, toolsCacheKey } from "../connections-rules.ts";
import type { ConnectionRow } from "../connections-store.ts";
import type { StoredCredential } from "../credentials.ts";
import { type CredentialUnreadable, type GrantRefused, OAuthFailed } from "../errors.ts";
import { apiKeyNativeTools } from "../native-tools.ts";
import { slackTools } from "../../../integrations/slack/tools.ts";
import type { ConnectionUpstreamsService } from "../upstreams.ts";

/**
 * A connection as the gateway (`@comp/integrations/gateway`, Promise-based) calls it (spec
 * 9.1.4): its MCP token source and tool-list cache, or its native tools. The gateway calls these
 * Promise callbacks; each runs its effect through the `Connections` layer's runner.
 */

export interface GatewayParts {
  readonly runner: Runner;
  readonly settings: ConnectionSettingsService;
  readonly upstreams: ConnectionUpstreamsService;
  readonly kv: Kv;
  readonly opened: (
    row: ConnectionRow,
  ) => Effect.Effect<StoredCredential, StoreError | CredentialUnreadable>;
  readonly persist: (
    row: ConnectionRow,
    credential: StoredCredential,
  ) => Effect.Effect<void, StoreError>;
  /** Marks the connection lost (`Connections.lost`). */
  readonly lost: (
    connectionId: string,
    code: ConnectionLostCode,
    error: string,
  ) => Effect.Effect<void>;
}

/** `@comp/integrations` and the native clients name a lost grant `ReconnectRequired`. */
const isLostGrant = (cause: unknown) =>
  cause instanceof Error && cause.name === "ReconnectRequired";

export function gatewayConnections(parts: GatewayParts) {
  const { runner, settings, upstreams, kv } = parts;

  /** Marks a connection lost in the background: the caller already has its failure. */
  const lostLater = (row: ConnectionRow, code: ConnectionLostCode, error: string) =>
    runner.fork(`connections: marking ${row.id} lost failed`, parts.lost(row.id, code, error));

  /** The access token of an `oauth` connection: refreshed and saved when it has expired. */
  const oauthToken = (row: ConnectionRow, entry: Integration, start: OAuthTokens) => {
    let tokens = start;
    const connect = entry.connect;

    return Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;

      if (connect.kind !== "oauth" || !tokensExpired(tokens, now)) return tokens.access_token;

      const client = settings.oauthClients[connect.client];

      if (!client)
        return yield* new OAuthFailed({
          message: `${entry.name} is not set up for Comp AI`,
          cause: null,
        });

      tokens = yield* upstreams
        .refreshTokens(connect, client, tokens, entry.id)
        .pipe(
          Effect.tapErrorTag("GrantRefused", () =>
            Effect.sync(() =>
              lostLater(row, "refresh_failed", `${entry.name} no longer accepts the sign-in.`),
            ),
          ),
        );

      yield* parts.persist(row, { kind: "oauth", client: connect.client, tokens });

      return tokens.access_token;
    });
  };

  /** Native tools that report a refused sign-in as a lost connection. */
  const reporting = (row: ConnectionRow, entry: Integration, tools: readonly LocalTool[]) =>
    tools.map(
      (tool): LocalTool => ({
        tool: tool.tool,
        call: async (args) => {
          try {
            return await tool.call(args);
          } catch (error) {
            if (isLostGrant(error))
              lostLater(row, "signed_out", `${entry.name} signed Comp AI out.`);

            throw error;
          }
        },
      }),
    );

  /** The cached tools/list answer of an MCP connection. */
  const cachedTools = (row: ConnectionRow) =>
    kvGet(kv, toolsCacheKey(row.id)).pipe(
      Effect.map((cached) => {
        const listed = cached ? Option.getOrNull(decodeTools(cached)) : null;

        // SAFETY: the cache holds only what `set` wrote: the server's own tools/list answer.
        return listed as readonly Tool[] | null;
      }),
    );

  /** A connection as the gateway calls it, or null when its entry has no tools. */
  return Effect.fnUntraced(function* (
    row: ConnectionRow,
    resolved: Resolved,
  ): Effect.fn.Return<
    GatewayConnection | null,
    StoreError | CredentialUnreadable | GrantRefused | OAuthFailed
  > {
    const { entry } = resolved;
    const tools = toolsCapability(entry);

    if (!tools) return null;

    const credential = yield* parts.opened(row);
    const base = { id: row.id, key: row.key, name: entry.name, access: row.access };

    if (tools.source === "mcp" && isMcpIntegration(entry) && credential.kind === "mcp-oauth") {
      const { kind: _kind, ...fields } = credential;
      // SAFETY: only this service writes these values (authenticated encryption under our
      // secret), from the SDK's own `Credentials`; the schema checks the tagged shape.
      const stored = fields as Credentials;

      return {
        ...base,
        source: "mcp",
        mcpUrl: entry.connect.mcpUrl,
        auth: connectionAuth(entry, settings.oauth, stored, (renewed) => {
          const { codeVerifier: _pending, ...kept } = renewed;

          return runner.run(parts.persist(row, { kind: "mcp-oauth", ...kept }));
        }),
        cache: {
          get: () => runner.run(cachedTools(row)),
          set: (list) =>
            runner.run(kvSet(kv, toolsCacheKey(row.id), JSON.stringify(list), TOOLS_CACHE_SECONDS)),
        },
        lost: () =>
          lostLater(row, "refresh_failed", `${entry.name} no longer accepts the sign-in.`),
      };
    }

    if (tools.source === "native" && credential.kind === "oauth") {
      const token = oauthToken(row, entry, credential.tokens);

      const native =
        tools.module === "google-workspace"
          ? googleWorkspaceTools(upstreams.googleAdmin(token))
          : tools.module === "slack"
            ? slackTools(upstreams.slackApi(yield* token))
            : null;

      return native
        ? { ...base, source: "native", tools: reporting(row, entry, toLocalTools(runner, native)) }
        : null;
    }

    if (tools.source === "native" && credential.kind === "api-key") {
      const native = apiKeyNativeTools(tools.module, credential.values, {
        fetch: upstreams.fetch,
      });

      return native
        ? { ...base, source: "native", tools: reporting(row, entry, toLocalTools(runner, native)) }
        : null;
    }

    return null;
  });
}
