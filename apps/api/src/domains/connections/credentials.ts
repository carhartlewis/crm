import { OAUTH_CLIENTS } from "@comp/integrations";
import { OAuthTokensSchema } from "@comp/integrations/oauth-client";
import { Effect, Option, Schema } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import {
  connectionAssociatedData,
  type CredentialSealer,
  type LegacyCipher,
  openLegacyText,
  openText,
  SEALED_PREFIX,
  sealText,
} from "./credentials-adapter.ts";
import { CredentialUnreadable } from "./errors.ts";

export {
  connectionAssociatedData,
  CREDENTIAL_PURPOSE,
  createCredentialSealer,
  type CredentialSealer,
  type LegacyCipher,
  legacyCipher,
  SEALED_PREFIX,
  sealCredential,
} from "./credentials-adapter.ts";

/**
 * Connection credentials at rest (spec 9.1.3, 12): sealed JSON, a tagged union on the connect
 * method. AES-256-GCM with a key that HKDF derives from `BETTER_AUTH_SECRET` for the purpose
 * `connection-credential`, and the associated data `connection:<workspaceId>:<connectionId>`,
 * so a sealed value opens only for its own connection. A port of comp-neo's `CredentialStore`.
 *
 * Only the API opens them (`gatewayConnections` and `scanSession` in `Connections`). They never go
 * into a shape, a job, a log, a tool result, the agent or a step token.
 */

/** MCP OAuth: the SDK's client, tokens and discovery, as `@comp/integrations/oauth` stores them. */
const McpOAuthCredential = Schema.Struct({
  kind: Schema.Literal("mcp-oauth"),
  client: Schema.optional(Schema.Unknown),
  tokens: Schema.optional(Schema.Unknown),
  discovery: Schema.optional(Schema.Unknown),
});

const OAuthCredential = Schema.Struct({
  kind: Schema.Literal("oauth"),
  client: Schema.Literals(OAUTH_CLIENTS),
  tokens: OAuthTokensSchema,
});

const AwsRoleCredential = Schema.Struct({
  kind: Schema.Literal("aws-role"),
  roleArn: Schema.String,
  externalId: Schema.String,
});

const ApiKeyCredential = Schema.Struct({
  kind: Schema.Literal("api-key"),
  values: Schema.Record(Schema.String, Schema.String),
});

export const StoredCredential = Schema.Union([
  McpOAuthCredential,
  OAuthCredential,
  AwsRoleCredential,
  ApiKeyCredential,
]);

export type StoredCredential = typeof StoredCredential.Type;

export type OAuthCredential = typeof OAuthCredential.Type;

export type AwsRoleCredential = typeof AwsRoleCredential.Type;

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredCredential));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

/** Whether a stored value is in this format (`v1.<iv>.<ciphertext and tag>`). */
export const isSealed = (value: string) => value.startsWith(SEALED_PREFIX);

/**
 * A phase 1 value as the union: an MCP connection's JSON, or a migrated Slack row's bare bot token
 * (the migration moved the team id to `account_key`). Null when it is neither.
 */
export function upgradeLegacyCredential(plain: string): StoredCredential | null {
  const text = plain.trim();

  if (/^xoxb-[\w-]+$/.test(text)) {
    return { kind: "oauth", client: "slack", tokens: { access_token: text, token_type: "bot" } };
  }

  const stored = Option.getOrNull(decodeStored(text));

  if (stored) return stored;

  const object = Option.getOrNull(Option.flatMap(decodeJson(text), decodeObject));

  if (!object || "kind" in object) return null;

  return {
    kind: "mcp-oauth",
    client: object["client"],
    tokens: object["tokens"],
    discovery: object["discovery"],
  };
}

export interface OpenedCredential {
  readonly credential: StoredCredential;
  /** The value sealed again in this format when the row held a phase 1 value; write it back. */
  readonly resealed: string | null;
}

/** A credential sealed for its own connection. */
export const sealStoredCredential = (
  sealer: CredentialSealer,
  workspaceId: string,
  connectionId: string,
  credential: StoredCredential,
) =>
  sealText(sealer, connectionAssociatedData(workspaceId, connectionId), JSON.stringify(credential));

const unreadable = () =>
  new CredentialUnreadable({ message: "The connection's credential is not readable" });

/**
 * Opens a connection's stored credential. A phase 1 value (better-auth's cipher) is opened with
 * the old cipher, wrapped as the union and sealed again: the caller writes `resealed` back, and
 * `Connections.resealLegacy` does it for every row when the API starts. Text the old cipher does
 * not open is refused, never read as plaintext; so is text that opens as nothing we know.
 */
export const openStoredCredential = Effect.fnUntraced(function* (
  sealer: CredentialSealer,
  legacy: LegacyCipher,
  workspaceId: string,
  connectionId: string,
  stored: string,
): Effect.fn.Return<OpenedCredential, CredentialUnreadable | StoreError> {
  if (isSealed(stored)) {
    const plain = yield* openText(
      sealer,
      connectionAssociatedData(workspaceId, connectionId),
      stored,
    );

    const credential = Option.getOrNull(decodeStored(plain));

    if (!credential) return yield* unreadable();

    return { credential, resealed: null };
  }

  const credential = upgradeLegacyCredential(yield* openLegacyText(legacy, stored));

  if (!credential) return yield* unreadable();

  return {
    credential,
    resealed: yield* sealStoredCredential(sealer, workspaceId, connectionId, credential),
  };
});
