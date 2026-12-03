import { OAUTH_CLIENTS } from "@comp/integrations";
import { OAuthTokensSchema } from "@comp/integrations/oauth-client";
import { Option, Schema } from "effect";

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

/** Seals and opens text for one record. */
export interface CredentialSealer {
  readonly seal: (associatedData: string, plaintext: string) => Promise<string>;
  /** Throws when the text is not ours, or is for another record. */
  readonly open: (associatedData: string, sealed: string) => Promise<string>;
}

/** What a sealed connection credential is bound to. */
export const connectionAssociatedData = (workspaceId: string, connectionId: string) =>
  `connection:${workspaceId}:${connectionId}`;

export const CREDENTIAL_PURPOSE = "connection-credential";

const FORMAT = "v1";
const IV_BYTES = 12;
const encoder = new TextEncoder();

/** How every value in this format starts. */
export const SEALED_PREFIX = `${FORMAT}.`;

/** Whether a stored value is in this format (`v1.<iv>.<ciphertext and tag>`). */
export const isSealed = (value: string) => value.startsWith(SEALED_PREFIX);

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(new Uint8Array(bytes)).toString("base64url");

function fromBase64url(text: string | undefined) {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text)) throw new Error("Malformed sealed value");

  return new Uint8Array(Buffer.from(text, "base64url"));
}

function associated(associatedData: string) {
  if (!associatedData) throw new Error("associatedData must name the record the secret is for");

  return encoder.encode(associatedData);
}

/** AES-256-GCM under a key HKDF derives from `secret` for `purpose`. */
export function createCredentialSealer(
  secret: string,
  purpose = CREDENTIAL_PURPOSE,
): CredentialSealer {
  const key = crypto.subtle
    .importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"])
    .then((base) =>
      crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(purpose) },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      ),
    );

  return {
    async seal(associatedData, plaintext) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));

      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: associated(associatedData) },
        await key,
        encoder.encode(plaintext),
      );

      return [FORMAT, base64url(iv), base64url(sealed)].join(".");
    },
    async open(associatedData, sealed) {
      const [format, ivText, bodyText, ...rest] = sealed.split(".");

      if (format !== FORMAT || rest.length > 0) throw new Error("Malformed sealed value");

      const plain = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: fromBase64url(ivText),
          additionalData: associated(associatedData),
        },
        await key,
        fromBase64url(bodyText),
      );

      return new TextDecoder("utf-8", { fatal: true }).decode(plain);
    },
  };
}

/** better-auth's `symmetricDecrypt` with `BETTER_AUTH_SECRET`: how phase 1 stored credentials. */
export interface LegacyCipher {
  readonly open: (sealed: string) => Promise<string>;
}

export async function sealCredential(
  sealer: CredentialSealer,
  workspaceId: string,
  connectionId: string,
  credential: StoredCredential,
) {
  return sealer.seal(
    connectionAssociatedData(workspaceId, connectionId),
    JSON.stringify(credential),
  );
}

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

/**
 * Opens a connection's stored credential. A phase 1 value (better-auth's cipher) is opened with
 * the old cipher, wrapped as the union and sealed again: the caller writes `resealed` back, and
 * `Connections.resealLegacy` does it for every row when the API starts. Text the old cipher does
 * not open is refused, never read as plaintext. Throws when it opens as nothing we know.
 */
export async function openCredential(
  sealer: CredentialSealer,
  legacy: LegacyCipher,
  workspaceId: string,
  connectionId: string,
  stored: string,
): Promise<OpenedCredential> {
  if (isSealed(stored)) {
    const credential = Option.getOrNull(
      decodeStored(await sealer.open(connectionAssociatedData(workspaceId, connectionId), stored)),
    );

    if (!credential) throw new Error("The connection's credential is not readable");

    return { credential, resealed: null };
  }

  const plain = await legacy.open(stored);
  const credential = upgradeLegacyCredential(plain);

  if (!credential) throw new Error("The connection's credential is not readable");

  return {
    credential,
    resealed: await sealCredential(sealer, workspaceId, connectionId, credential),
  };
}
