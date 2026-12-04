import { APIError, betterAuth, type AuthContext, type BetterAuthOptions } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { decryptOAuthToken } from "better-auth/oauth2";
import { customSession } from "better-auth/plugins/custom-session";
import { organization } from "better-auth/plugins/organization";
import { Option, Schema } from "effect";
import { GOOGLE_CALENDAR_READ_SCOPE, GMAIL_SCOPES, parseScopes } from "../email/access.ts";
import type { Kv } from "../kv/index.ts";
import type { ImageCache } from "../storage/index.ts";
import { desktopHandoff } from "./desktop-handoff.ts";
import { idTokenEmail } from "./google-account.ts";
import { mcpPlugins, type McpAuthOptions } from "./mcp.ts";
import {
  isWorkspaceLogo,
  isWorkspaceSlug,
  normalizeWebsite,
  normalizeWorkspaceName,
  workspaceSchema,
} from "../workspace/index.ts";

export type AuthDatabase = NonNullable<BetterAuthOptions["database"]>;

export type AuthStorage = NonNullable<BetterAuthOptions["secondaryStorage"]>;

/** Adapts the shared KV store to better-auth's secondary storage contract. */
export function authStorage(kv: Kv): AuthStorage {
  return {
    get: (key) => kv.get(key),
    getAndDelete: (key) => kv.take(key),
    increment: (key, ttl) => kv.increment(key, ttl),
    set: (key, value, ttl) => kv.set(key, value, ttl),
    delete: (key) => kv.delete(key),
  };
}

export interface AuthDependencies {
  /** Postgres pool or adapter owned by the API process. */
  database: AuthDatabase;
  /** Session and rate-limit storage; Redis in deployed environments. */
  kv: Kv;
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  /** Google OAuth client. Sign-in is Google-only; accounts are created on first sign-in. */
  google: GoogleClient;
  /** Copies profile pictures and workspace logos into storage. Omit to keep remote URLs. */
  images?: ImageCache;
  /** Calls Google's userinfo endpoint for a missing profile picture. Defaults to `fetch`. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The MCP authorization server for the connections gateway (see mcp.ts). */
  mcp: McpAuthOptions;
  /**
   * Runs after a workspace is created, without delaying the response: the API researches its
   * website into workspace memory. Must not throw.
   */
  onWorkspaceCreated?: (workspaceId: string) => void;
  /**
   * Whether the API has memory on (a Supermemory key). The session carries it, so the web app
   * knows before it draws a memory graph, with no request of its own (ADR 0037).
   */
  memoryEnabled?: boolean;
  /**
   * Runs after someone joins a workspace (added, or an invitation accepted), without delaying the
   * response: the API records the `member.joined` workflow event. Must not throw.
   */
  onMemberJoined?: (workspaceId: string, userId: string) => void;
  /**
   * Runs after an owner or admin removes someone from a workspace, without delaying the
   * response: the API pauses the browser sign-ins they saved (ADR 0058). Must not throw.
   */
  onMemberRemoved?: (workspaceId: string, userId: string) => void;
  /**
   * Runs after a Google sign-in or link writes the member's `account` row: the API keeps the
   * mailbox (ADR 0041) in step with the grant. Failures only log; they never block sign-in.
   */
  onGoogleAccount?: (grant: GoogleGrant) => Promise<void>;
}

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
  /**
   * Scopes Google sign-in asks for on top of `openid email profile`. Defaults to Gmail send and
   * read (ADR 0041). Granular consent can drop them; sign-in still works.
   */
  scopes?: readonly string[];
}

/** A Google grant as the API needs it for the mailbox. Holds no tokens. */
export interface GoogleGrant {
  /** better-auth's `account.id`. */
  readonly accountId: string;
  readonly userId: string;
  /** Google's stable account id (`sub`). */
  readonly googleSub: string;
  /** The Google account's address (the id token's `email`, else the user's). */
  readonly address: string;
  /** What the person granted, from Google's tokeninfo (else better-auth's stored scopes). */
  readonly grantedScopes: readonly string[];
  /** Whether the row holds a refresh token, so the CRM can act when the person is away. */
  readonly hasRefreshToken: boolean;
}

export { createGoogleAccountStore, idTokenEmail } from "./google-account.ts";

export type { GoogleAccount, GoogleAccountStore, GoogleTokenUpdate } from "./google-account.ts";

interface WorkspaceFields {
  name?: string;
  website?: string;
}

/** Validates the name and website being written; on update, only the fields present. */
function validWorkspaceFields(
  input: { name?: string; website?: unknown; slug?: string; logo?: string | null },
  creating: boolean,
) {
  if (input.slug !== undefined && !isWorkspaceSlug(input.slug)) {
    throw new APIError("BAD_REQUEST", {
      message: "Use lowercase letters, numbers, and single hyphens",
    });
  }

  if (input.logo && !isWorkspaceLogo(input.logo)) {
    throw new APIError("BAD_REQUEST", { message: "Logo must be an https URL" });
  }

  const fields: WorkspaceFields = {};

  if (creating || input.name !== undefined) {
    const name = normalizeWorkspaceName(input.name ?? "");

    if (!name.ok) throw new APIError("BAD_REQUEST", { message: name.message });

    fields.name = name.name;
  }

  if (creating || input.website !== undefined) {
    const website = normalizeWebsite(String(input.website ?? ""));

    if (!website.ok) throw new APIError("BAD_REQUEST", { message: website.message });

    fields.website = website.url;
  }

  return fields;
}

/** The website's logo (or favicon) URL in storage, or `undefined` when it can't be fetched. */
async function faviconFor(images: ImageCache | undefined, website: string | undefined) {
  if (!images || !website) return undefined;

  return images.logo(website).catch(() => undefined);
}

/**
 * Workspaces are better-auth organizations, stored in the `workspace` table with a required
 * website. Name and website are re-validated here so every client gets the same rules.
 * Without an explicit logo, a workspace takes its website's logo (context.dev), else its favicon.
 */
export function workspaces(
  images?: ImageCache,
  onCreated?: (workspaceId: string) => void,
  onMemberJoined?: (workspaceId: string, userId: string) => void,
  onMemberRemoved?: (workspaceId: string, userId: string) => void,
) {
  return organization({
    schema: workspaceSchema,
    creatorRole: "owner",
    organizationLimit: 10,
    membershipLimit: 200,
    disableOrganizationDeletion: true,
    organizationHooks: {
      beforeCreateOrganization: async ({ organization: workspace }) => {
        const data = { ...workspace, ...validWorkspaceFields(workspace, true) };

        if (!data.logo) {
          const logo = await faviconFor(images, data.website);

          if (logo) data.logo = logo;
        }

        return { data };
      },
      afterCreateOrganization: async ({ organization: workspace }) => {
        onCreated?.(workspace.id);
      },
      afterAddMember: async ({ member }) => {
        onMemberJoined?.(member.organizationId, member.userId);
      },
      afterAcceptInvitation: async ({ member }) => {
        onMemberJoined?.(member.organizationId, member.userId);
      },
      afterRemoveMember: async ({ member }) => {
        onMemberRemoved?.(member.organizationId, member.userId);
      },
      beforeUpdateOrganization: async ({ organization: changes }) => {
        const data = { ...changes, ...validWorkspaceFields(changes, false) };

        // A new website brings its own logo, unless this update also sets one.
        if (data.logo === undefined) {
          const logo = await faviconFor(images, data.website);

          if (logo !== undefined) data.logo = logo;
        }

        return { data };
      },
    },
  });
}

/**
 * On sign-in, copies the user's (Google) profile picture into storage, and gives the active
 * workspace its website's favicon if it has no logo yet. Both happen once: later sign-ins
 * find the stored URLs.
 */
export async function cacheSignInImages(
  images: ImageCache,
  context: AuthContext,
  userId: string,
  workspaceId: string | null,
  fetchImpl: NonNullable<AuthDependencies["fetch"]> = fetch,
) {
  const user = await context.internalAdapter.findUserById(userId);
  const source = user && (user.image || (await googlePicture(context, user.id, fetchImpl)));

  if (user && source && !images.isStored(source)) {
    const image = await images.avatar(user.id, source);

    if (image) await context.internalAdapter.updateUser(user.id, { image });
  }

  if (!workspaceId) return;

  const workspace = await context.adapter.findOne<{ logo?: string | null; website?: string }>({
    model: "organization",
    where: [{ field: "id", value: workspaceId }],
  });

  if (!workspace || workspace.logo || !workspace.website) return;

  const logo = await images.logo(workspace.website);

  if (logo) {
    await context.adapter.update({
      model: "organization",
      where: [{ field: "id", value: workspaceId }],
      update: { logo },
    });
  }
}

const decodeUserInfo = Schema.decodeUnknownSync(
  Schema.Struct({ picture: Schema.optional(Schema.String) }),
);

/**
 * Google can leave `picture` out of the ID token (seen for a Workspace account with a ~1.5 kB
 * photo URL), and better-auth reads only the ID token, so the user is saved without an image.
 * The userinfo endpoint still returns it, for the access token stored at sign-in.
 */
async function googlePicture(
  context: AuthContext,
  userId: string,
  fetchImpl: NonNullable<AuthDependencies["fetch"]>,
) {
  const accounts = await context.internalAdapter.findAccounts(userId);
  const stored = accounts.find((account) => account.providerId === "google")?.accessToken;

  if (!stored) return null;

  // Encrypted at rest (`account.encryptOAuthTokens`); older plain rows pass through unchanged.
  const accessToken = await decryptOAuthToken(stored, context);

  const response = await fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) return null;

  return decodeUserInfo(await response.json()).picture ?? null;
}

/** Failures only log: images are a nicety and never block sign-in. */
async function cacheSignInImagesSafely(
  images: ImageCache,
  context: AuthContext,
  userId: string,
  workspaceId: string | null,
  fetchImpl: AuthDependencies["fetch"],
) {
  try {
    await cacheSignInImages(images, context, userId, workspaceId, fetchImpl);
  } catch (error) {
    context.logger.warn("Couldn't cache sign-in images", error);
  }
}

const decodeTokenInfo = Schema.decodeUnknownOption(
  Schema.Struct({ scope: Schema.optional(Schema.String) }),
);

/**
 * The scopes an access token really carries, from Google's tokeninfo. better-auth updates its
 * stored `scope` only on a link, not on a later sign-in, and granular consent can drop scopes,
 * so the stored value can be wrong. `null` when Google does not answer.
 */
async function grantedScopes(
  accessToken: string,
  fetchImpl: NonNullable<AuthDependencies["fetch"]>,
): Promise<string[] | null> {
  const response = await fetchImpl("https://oauth2.googleapis.com/tokeninfo", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ access_token: accessToken }),
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) return null;

  const scope = Option.getOrUndefined(decodeTokenInfo(await response.json()))?.scope;

  return scope === undefined ? null : parseScopes(scope);
}

interface StoredGoogleAccount {
  id: string;
  userId: string;
  providerId: string;
  accountId: string;
  accessToken?: string | null;
  refreshToken?: string | null;
  idToken?: string | null;
  scope?: string | null;
}

/** The grant behind a Google `account` row that better-auth just wrote. */
export async function googleGrant(
  context: AuthContext,
  account: StoredGoogleAccount,
  fetchImpl: NonNullable<AuthDependencies["fetch"]> = fetch,
): Promise<GoogleGrant | null> {
  if (account.providerId !== "google") return null;

  const accessToken = account.accessToken
    ? await decryptOAuthToken(account.accessToken, context)
    : null;

  const fromGoogle = accessToken
    ? await grantedScopes(accessToken, fetchImpl).catch(() => null)
    : null;

  const scopes = fromGoogle ?? parseScopes(account.scope);

  const address =
    idTokenEmail(account.idToken) ??
    (await context.internalAdapter.findUserById(account.userId))?.email ??
    null;

  if (!address) return null;

  return {
    accountId: account.id,
    userId: account.userId,
    googleSub: account.accountId,
    address: address.toLowerCase(),
    grantedScopes: scopes,
    hasRefreshToken: Boolean(account.refreshToken),
  };
}

/** Hands a new or renewed Google grant to the API. Never throws: sign-in must not fail on it. */
async function reportGoogleGrant(
  deps: AuthDependencies,
  context: AuthContext,
  account: StoredGoogleAccount,
) {
  const { onGoogleAccount } = deps;

  if (!onGoogleAccount || account.providerId !== "google") return;

  try {
    const grant = await googleGrant(context, account, deps.fetch);

    if (grant) await onGoogleAccount(grant);
  } catch (error) {
    context.logger.warn("Couldn't update the mailbox after Google sign-in", error);
  }
}

const decodeActiveWorkspace = Schema.decodeUnknownSync(
  Schema.Struct({ activeOrganizationId: Schema.optional(Schema.NullOr(Schema.String)) }),
);

const LeftMember = Schema.Struct({ organizationId: Schema.String, userId: Schema.String });

const decodeLeftMember = Schema.decodeUnknownOption(LeftMember);

/**
 * After `/organization/leave` succeeds, the member who left, as `afterRemoveMember` reports a
 * removed one. A refused leave answers with an error, which does not decode.
 */
export function memberLeft(onMemberRemoved?: (workspaceId: string, userId: string) => void) {
  return createAuthMiddleware(async (ctx) => {
    if (!onMemberRemoved || ctx.path !== "/organization/leave") return;

    Option.map(decodeLeftMember(ctx.context.returned), (member) =>
      onMemberRemoved(member.organizationId, member.userId),
    );
  });
}

/**
 * Server-only better-auth instance. Sessions are read from KV on every request (no cookie
 * cache, so revocation is immediate) and also persisted in Postgres to survive a cache flush.
 */
export function createAuth(deps: AuthDependencies) {
  const auth = betterAuth({
    appName: "Comp AI",
    // Leaving a workspace deletes the membership without `afterRemoveMember`: tell the API too.
    hooks: { after: memberLeft(deps.onMemberRemoved) },
    // Only the API uses Google credentials, including for unattended mailbox sync.
    disabledPaths: ["/get-access-token", "/refresh-token"],
    database: deps.database,
    secondaryStorage: authStorage(deps.kv),
    secret: deps.secret,
    baseURL: deps.baseURL,
    trustedOrigins: deps.trustedOrigins,
    socialProviders: {
      google: {
        clientId: deps.google.clientId,
        clientSecret: deps.google.clientSecret,
        // Gmail send and read come with sign-in (ADR 0041). Offline access with consent, so Google
        // always returns a refresh token; select_account so a person with two Google accounts
        // picks one.
        scope: [...(deps.google.scopes ?? [...GMAIL_SCOPES, GOOGLE_CALENDAR_READ_SCOPE])],
        accessType: "offline",
        prompt: "select_account consent",
      },
    },
    account: {
      // Google tokens can read and send mail: they are encrypted at rest. Read them through
      // `createGoogleAccountStore` or better-auth's `getAccessToken`, never from the row.
      encryptOAuthTokens: true,
    },
    session: {
      storeSessionInDatabase: true,
      // No cookie cache: it lets a revoked session or deleted user stay valid until the cached
      // cookie expires. Sessions are already in Redis, so a real lookup costs ~1ms.
      cookieCache: { enabled: false },
    },
    rateLimit: { enabled: true, storage: "secondary-storage" },
    advanced: {
      // Set by apps/api from the TCP peer (or its loopback proxy), never trusted from clients.
      ipAddress: { ipAddressHeaders: ["x-comp-client-ip"] },
    },
    databaseHooks: {
      // Keeps the mailbox in step with each Google grant: a first sign-in, a later sign-in with
      // new tokens, or a link that asks for the Gmail scopes again (ADR 0041).
      account: {
        create: {
          after: async (account, context) => {
            const hookContext = context?.context;

            if (hookContext) await reportGoogleGrant(deps, hookContext, account);
          },
        },
        update: {
          after: async (account, context) => {
            const hookContext = context?.context;

            if (hookContext && account) await reportGoogleGrant(deps, hookContext, account);
          },
        },
      },
      session: {
        create: {
          // Sign-in lands in the user's most recently joined workspace, so workspace-scoped
          // endpoints work without an extra `setActive` round trip.
          before: async (session, context) => {
            if (!context) return;

            const [membership] = await context.context.adapter.findMany<{ organizationId: string }>(
              {
                model: "member",
                where: [{ field: "userId", value: session.userId }],
                sortBy: { field: "createdAt", direction: "desc" },
                limit: 1,
              },
            );

            return {
              data: { ...session, activeOrganizationId: membership?.organizationId ?? null },
            };
          },
          after: async (session, context) => {
            const { images } = deps;

            if (!context || !images) return;

            const { activeOrganizationId } = decodeActiveWorkspace(session);

            await context.context.runInBackgroundOrAwait(
              cacheSignInImagesSafely(
                images,
                context.context,
                session.userId,
                activeOrganizationId ?? null,
                deps.fetch,
              ),
            );
          },
        },
      },
    },
    plugins: [
      workspaces(deps.images, deps.onWorkspaceCreated, deps.onMemberJoined, deps.onMemberRemoved),
      // Desktop sign-in: system browser + loopback + PKCE (see desktop-handoff.ts).
      desktopHandoff(),
      // The agent's tokens for the connections gateway at /api/mcp.
      ...mcpPlugins(deps.mcp),
      // Server facts the web app needs on every page ride on the session it already loads. This
      // runs on every session read, so it must not query: mailbox state syncs through its shape.
      customSession(async (data) => ({
        ...data,
        memoryEnabled: deps.memoryEnabled ?? false,
      })),
    ],
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
