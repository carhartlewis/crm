import type { AuthContext } from "better-auth";
import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";
import { Option, Schema } from "effect";

/**
 * The Google sign-in account of a member, with its tokens decrypted. better-auth owns the row
 * (`account`, ADR 0041); the tokens are encrypted at rest (`account.encryptOAuthTokens`).
 */
export interface GoogleAccount {
  /** better-auth's `account.id`. */
  readonly id: string;
  readonly userId: string;
  /** Google's stable account id (`sub`), better-auth's `account.accountId`. */
  readonly googleSub: string;
  readonly accessToken: string | null;
  readonly accessTokenExpiresAt: Date | null;
  readonly refreshToken: string | null;
  /** better-auth's stored scopes, comma separated. */
  readonly scope: string | null;
}

export interface GoogleTokenUpdate {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  /** Google sends a new refresh token only sometimes; keep the old one when it doesn't. */
  readonly refreshToken?: string | null;
  readonly refreshTokenExpiresAt?: Date | null;
}

/** Reads and writes Google tokens through better-auth, so they stay encrypted the same way. */
export interface GoogleAccountStore {
  /** The member's Google account (the most recently updated one), or `null`. */
  find(userId: string): Promise<GoogleAccount | null>;
  /** Saves refreshed tokens, encrypted. Runs no better-auth hooks: it is not a new grant. */
  saveTokens(accountId: string, tokens: GoogleTokenUpdate): Promise<void>;
  /** Encrypts a value with the auth secret (for tokens cached in KV). */
  seal(value: string): Promise<string>;
  /** Decrypts a value from {@link seal}. */
  unseal(value: string): Promise<string>;
}

interface StoredTokenUpdate {
  accessToken: string;
  accessTokenExpiresAt: Date;
  updatedAt: Date;
  refreshToken?: string;
  refreshTokenExpiresAt?: Date | null;
}

interface StoredAccount {
  id: string;
  userId: string;
  providerId: string;
  accountId: string;
  accessToken?: string | null;
  accessTokenExpiresAt?: Date | string | null;
  refreshToken?: string | null;
  scope?: string | null;
  updatedAt?: Date | string | null;
}

function date(value: Date | string | null | undefined) {
  if (!value) return null;

  const parsed = new Date(value);

  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function decrypted(context: AuthContext, token: string | null | undefined) {
  return token ? await decryptOAuthToken(token, context) : null;
}

async function encrypted(context: AuthContext, token: string) {
  return (await setTokenUtil(token, context)) ?? token;
}

export function createGoogleAccountStore(context: AuthContext): GoogleAccountStore {
  return {
    async find(userId) {
      const accounts: StoredAccount[] = await context.internalAdapter.findAccounts(userId);

      const google = accounts
        .filter((account) => account.providerId === "google")
        .toSorted(
          (a, b) => (date(b.updatedAt)?.getTime() ?? 0) - (date(a.updatedAt)?.getTime() ?? 0),
        )[0];

      if (!google) return null;

      return {
        id: google.id,
        userId: google.userId,
        googleSub: google.accountId,
        accessToken: await decrypted(context, google.accessToken),
        accessTokenExpiresAt: date(google.accessTokenExpiresAt),
        refreshToken: await decrypted(context, google.refreshToken),
        scope: google.scope ?? null,
      };
    },

    async saveTokens(accountId, tokens) {
      const update: StoredTokenUpdate = {
        accessToken: await encrypted(context, tokens.accessToken),
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        updatedAt: new Date(),
      };

      if (tokens.refreshToken) update.refreshToken = await encrypted(context, tokens.refreshToken);

      if (tokens.refreshTokenExpiresAt !== undefined)
        update.refreshTokenExpiresAt = tokens.refreshTokenExpiresAt;

      // The adapter, not the internal adapter: a refresh is not a new grant, so the account hooks
      // (which update the mailbox) must not run.
      await context.adapter.update({
        model: "account",
        where: [{ field: "id", value: accountId }],
        update,
      });
    },

    seal: (value) => encrypted(context, value),
    unseal: async (value) => (await decrypted(context, value)) ?? "",
  };
}

const IdTokenClaims = Schema.Struct({ email: Schema.optional(Schema.String) });

const decodeClaims = Schema.decodeUnknownOption(Schema.fromJsonString(IdTokenClaims));

/**
 * The `email` claim of an id token better-auth stored at sign-in. The signature is not checked:
 * better-auth took the token from Google's token endpoint over TLS, and the address is only shown.
 */
export function idTokenEmail(idToken: string | null | undefined): string | null {
  const payload = idToken?.split(".")[1];

  if (!payload) return null;

  try {
    const json = new TextDecoder().decode(
      Uint8Array.fromBase64(payload, { alphabet: "base64url" }),
    );

    return Option.getOrUndefined(decodeClaims(json))?.email ?? null;
  } catch {
    return null;
  }
}
