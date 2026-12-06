import {
  completeAuthorization,
  type OAuthClientConfig,
  offersMcpOAuth,
  startAuthorization,
} from "@comp/integrations/oauth";
import {
  exchangeOAuthCode,
  type FetchFn,
  refreshOAuthTokens,
} from "@comp/integrations/oauth-client";
import { DateTime, Effect } from "effect";
import {
  createGoogleAdminClient,
  type GoogleAdminClient,
} from "../../integrations/google-workspace/client.ts";
import { makeRunner } from "../../platform/runtime.ts";
import { GrantRefused, OAuthFailed } from "./errors.ts";
import { createSlackApi, type SlackApi } from "../../integrations/slack/client.ts";
import type { ConnectionUpstreamsService } from "./upstreams.ts";

/** What the upstreams are made of; tests pass fakes of the network parts. */
export interface UpstreamOptions {
  readonly oauth: OAuthClientConfig;
  /** For token requests and native tools. */
  readonly fetch: FetchFn;
  readonly logo: (website: string) => Promise<string | null>;
  /** `offersMcpOAuth` over the OAuth client's fetch by default. */
  readonly checkServer?: ((mcpUrl: string) => Promise<boolean>) | undefined;
  readonly googleAdmin?: ((token: () => Promise<string>) => GoogleAdminClient) | undefined;
  readonly slackApi?: ((token: string) => SlackApi) | undefined;
}

const failed = (message: string) => (cause: unknown) => new OAuthFailed({ message, cause });

/** `@comp/integrations` names a lost grant `ReconnectRequired`. */
const isLostGrant = (cause: unknown) =>
  cause instanceof Error && cause.name === "ReconnectRequired";

/**
 * The upstreams over `options`. The Google Admin client reads its token through the calling
 * layer's runner, so the layer needs a `Scope`.
 */
export const makeConnectionUpstreams = Effect.fnUntraced(function* (options: UpstreamOptions) {
  const { oauth } = options;
  const fetchFn = options.fetch;
  const runner = yield* makeRunner();

  const upstreams: ConnectionUpstreamsService = {
    checkServer: (mcpUrl) =>
      Effect.tryPromise(() =>
        options.checkServer ? options.checkServer(mcpUrl) : offersMcpOAuth(mcpUrl, oauth.fetch),
      ).pipe(Effect.orElseSucceed(() => false)),
    startMcp: (app, state) =>
      Effect.tryPromise({
        try: () => startAuthorization(app, oauth, state),
        catch: failed(`${app.name} discovery failed`),
      }),
    completeMcp: (app, pending, callback) =>
      Effect.tryPromise({
        try: () => completeAuthorization(app, oauth, pending, callback),
        catch: failed(`${app.name} sign-in failed`),
      }),
    exchangeCode: Effect.fnUntraced(function* (connect, client, code) {
      const now = yield* DateTime.nowAsDate;

      return yield* Effect.tryPromise({
        try: () => exchangeOAuthCode(connect, client, oauth.redirectUrl, code, fetchFn, now),
        catch: failed("The code exchange failed"),
      });
    }),
    refreshTokens: Effect.fnUntraced(function* (connect, client, tokens, integration) {
      const now = yield* DateTime.nowAsDate;

      return yield* Effect.tryPromise({
        try: () => refreshOAuthTokens(connect, client, tokens, fetchFn, now, integration),
        catch: (cause) =>
          isLostGrant(cause)
            ? new GrantRefused({ message: `${integration} no longer accepts the sign-in.` })
            : new OAuthFailed({ message: "The token refresh failed", cause }),
      });
    }),
    logo: (website) =>
      Effect.tryPromise(() => options.logo(website)).pipe(Effect.orElseSucceed(() => null)),
    fetch: fetchFn,
    googleAdmin: (token) => {
      const read = () => runner.run(token);

      return options.googleAdmin
        ? options.googleAdmin(read)
        : createGoogleAdminClient({ token: read, fetch: fetchFn });
    },
    slackApi: (token) =>
      options.slackApi ? options.slackApi(token) : createSlackApi(token, fetchFn),
  };

  return upstreams;
});
