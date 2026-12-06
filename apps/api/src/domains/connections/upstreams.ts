import type { McpIntegration, OAuthConnect } from "@comp/integrations";
import type {
  AuthorizationCallback,
  Credentials,
  PendingAuthorization,
} from "@comp/integrations/oauth";
import type {
  FetchFn,
  OAuthClientSecret,
  OAuthGrant,
  OAuthTokens,
} from "@comp/integrations/oauth-client";
import { Context, Effect, Layer } from "effect";
import type { GoogleAdminClient } from "../../integrations/google-workspace/client.ts";
import { Images } from "../../platform/images.ts";
import { ConnectionSettings } from "./connection-settings.ts";
import type { GrantRefused, OAuthFailed } from "./errors.ts";
import type { SlackApi } from "../../integrations/slack/client.ts";
import { makeConnectionUpstreams } from "./upstreams-adapter.ts";

/**
 * The apps' own servers, as connections reach them: MCP OAuth discovery and sign-in, OAuth code
 * exchange and refresh, logos, and the clients the native tools call. Every call is one named
 * effect; `upstreams-adapter.ts` makes them over `@comp/integrations` and `fetch`.
 */
export interface ConnectionUpstreamsService {
  /** Whether a URL is an MCP server with MCP OAuth. */
  readonly checkServer: (mcpUrl: string) => Effect.Effect<boolean>;
  /** Discovery, registration and the authorize URL of an MCP OAuth start. */
  readonly startMcp: (
    app: McpIntegration,
    state: string,
  ) => Effect.Effect<PendingAuthorization, OAuthFailed>;
  /** Redeems an MCP OAuth callback's code: what to store on the connection. */
  readonly completeMcp: (
    app: McpIntegration,
    pending: Credentials,
    callback: AuthorizationCallback,
  ) => Effect.Effect<Credentials, OAuthFailed>;
  /** Redeems an `oauth` entry's code at its token endpoint. */
  readonly exchangeCode: (
    connect: OAuthConnect,
    client: OAuthClientSecret,
    code: string,
  ) => Effect.Effect<OAuthGrant, OAuthFailed>;
  /** New tokens from the refresh token; `GrantRefused` when the app no longer accepts it. */
  readonly refreshTokens: (
    connect: OAuthConnect,
    client: OAuthClientSecret,
    tokens: OAuthTokens,
    integration: string,
  ) => Effect.Effect<OAuthTokens, GrantRefused | OAuthFailed>;
  /** Copies a domain's logo into our storage; null when there is none. */
  readonly logo: (website: string) => Effect.Effect<string | null>;
  /** For native tools' requests. */
  readonly fetch: FetchFn;
  /** The Google Admin client; it runs `token` for each request, which refreshes it when due. */
  readonly googleAdmin: <E>(token: Effect.Effect<string, E>) => GoogleAdminClient;
  readonly slackApi: (token: string) => SlackApi;
}

export class ConnectionUpstreams extends Context.Service<
  ConnectionUpstreams,
  ConnectionUpstreamsService
>()("@comp/api/connections/ConnectionUpstreams") {
  /** Over `fetch`, the settings' OAuth client and the image cache. */
  static readonly layer = Layer.effect(
    ConnectionUpstreams,
    Effect.gen(function* () {
      const { oauth } = yield* ConnectionSettings;
      const images = yield* Images;

      return yield* makeConnectionUpstreams({
        oauth,
        fetch,
        logo: (website) => images.logo(website),
      });
    }),
  );
}
