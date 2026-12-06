import { type Integration, integrations, type OAuthClientKey } from "@comp/integrations";
import type { OAuthClientConfig } from "@comp/integrations/oauth";
import type { OAuthClientSecret } from "@comp/integrations/oauth-client";
import { publicFetch } from "@comp/integrations/public-fetch";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { ConnectionsConfig } from "./config.ts";
import {
  createCredentialSealer,
  type CredentialSealer,
  type LegacyCipher,
  legacyCipher,
} from "./credentials-adapter.ts";

export interface ConnectionSettingsService {
  /** This app as an OAuth client of MCP servers, and the redirect every OAuth entry returns to. */
  readonly oauth: OAuthClientConfig;
  /** Client ids and secrets of `oauth` entries; a missing one means not set up. */
  readonly oauthClients: Partial<Record<OAuthClientKey, OAuthClientSecret>>;
  /** Personal settings → Connections; the callback returns here. */
  readonly page: URL;
  /** Where the CloudFormation template lives; null without AWS connections. */
  readonly aws: { readonly region: string; readonly templateBaseUrl: string } | null;
  /** The catalog (`integrations` from `@comp/integrations`). */
  readonly entries: readonly Integration[];
  /** Seals credentials and pending starts (`credentials.ts`). */
  readonly sealer: CredentialSealer;
  /** Opens phase 1 values (better-auth's cipher) so they can be sealed again. */
  readonly legacy: LegacyCipher;
}

/** What connections read from the app's configuration, built once. */
export class ConnectionSettings extends Context.Service<
  ConnectionSettings,
  ConnectionSettingsService
>()("@comp/api/connections/ConnectionSettings") {
  static readonly layer = Layer.effect(
    ConnectionSettings,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const extra = yield* ConnectionsConfig;
      const api = config.authUrl;
      const secret = Redacted.value(config.authSecret);

      const oauth: OAuthClientConfig = {
        // Every request to an app's servers resolves the host first and refuses non-public
        // addresses: custom connectors are URLs people type.
        fetch: publicFetch(),
        clientName: "Comp AI",
        clientUri: config.webOrigin.origin,
        redirectUrl: new URL("/api/connections/callback", api).href,
        // Third-party servers must be able to fetch the document, so only on a public https URL.
        clientMetadataUrl:
          api.protocol === "https:"
            ? new URL("/api/connections/client-metadata.json", api).href
            : undefined,
      };

      const oauthClients: Partial<Record<OAuthClientKey, OAuthClientSecret>> = {
        "google-admin": Option.match(extra.googleAdmin, {
          onSome: (client) => ({ id: client.id, secret: Redacted.value(client.secret) }),
          onNone: () => ({
            id: config.googleClientId,
            secret: Redacted.value(config.googleClientSecret),
          }),
        }),
      };

      if (Option.isSome(config.slackClientId) && Option.isSome(config.slackClientSecret)) {
        oauthClients.slack = {
          id: config.slackClientId.value,
          secret: Redacted.value(config.slackClientSecret.value),
        };
      }

      return ConnectionSettings.of({
        oauth,
        oauthClients,
        page: new URL("/settings/connections", config.webOrigin),
        aws: Option.match(extra.aws, {
          onSome: (aws) => ({ region: aws.region, templateBaseUrl: aws.templateBaseUrl }),
          onNone: () => null,
        }),
        entries: integrations,
        sealer: createCredentialSealer(secret),
        legacy: legacyCipher(secret),
      });
    }),
  );
}
