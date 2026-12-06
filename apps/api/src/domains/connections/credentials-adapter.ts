/**
 * The sealing of connection credentials (spec 9.1.3, 12) over WebCrypto, and phase 1's cipher
 * (better-auth's `symmetricDecrypt`). The Promise calls live here; `credentials.ts` uses them
 * through one named effect each.
 */
import { symmetricDecrypt } from "better-auth/crypto";
import { Effect } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { CredentialUnreadable } from "./errors.ts";
import type { StoredCredential } from "./credentials.ts";

/** Seals and opens text for one record. */
export interface CredentialSealer {
  readonly seal: (associatedData: string, plaintext: string) => Promise<string>;
  /** Rejects when the text is not ours, or is for another record. */
  readonly open: (associatedData: string, sealed: string) => Promise<string>;
}

/** better-auth's `symmetricDecrypt` with `BETTER_AUTH_SECRET`: how phase 1 stored credentials. */
export interface LegacyCipher {
  readonly open: (sealed: string) => Promise<string>;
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

/** better-auth's AES via `symmetricDecrypt`, keyed by `BETTER_AUTH_SECRET`: phase 1's cipher. */
export function legacyCipher(secret: string): LegacyCipher {
  return { open: (data) => symmetricDecrypt({ key: secret, data }) };
}

/** A credential sealed for its connection, as a Promise (scripts and test fixtures). */
export function sealCredential(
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
 * Seals text for a record. Encryption rejects only on a bug (such as empty associated data), so a
 * rejection is a `StoreError`, which the service method makes a logged defect.
 */
export const sealText = (sealer: CredentialSealer, associatedData: string, plaintext: string) =>
  storeCall("connections.seal", () => sealer.seal(associatedData, plaintext));

/** Opens text sealed for a record; text that is not ours, or another record's, is unreadable. */
export const openText = (sealer: CredentialSealer, associatedData: string, sealed: string) =>
  Effect.tryPromise({
    try: () => sealer.open(associatedData, sealed),
    catch: () => new CredentialUnreadable({ message: "The sealed value does not open." }),
  });

/** Opens a phase 1 value with the old cipher. */
export const openLegacyText = (legacy: LegacyCipher, sealed: string) =>
  Effect.tryPromise({
    try: () => legacy.open(sealed),
    catch: () => new CredentialUnreadable({ message: "The phase 1 value does not open." }),
  });
