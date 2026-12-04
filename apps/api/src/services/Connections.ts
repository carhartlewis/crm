import {
  type CatalogEntry,
  type CompleteConnection,
  type ConnectionInfo,
  type ConnectionStart,
  Forbidden,
  Invalid,
  NoActiveWorkspace,
  NotFound,
  type StartConnection,
  type UpdateConnection,
  UpstreamUnavailable,
} from "@comp/core/api";
import { type ConnectionLostCode, ERROR_TEXT_MAX } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { Kv as KvStore } from "@comp/core/kv";
import {
  type Access,
  connectorKey,
  connectorNameError,
  connectorUrlError,
  customConnectorIdOf,
  customIntegration,
  customIntegrationId,
  type Integration,
  integrations,
  isMcpIntegration,
  isScanInterval,
  type McpIntegration,
  type OAuthClientKey,
  type ScanCapability,
  scanCapability,
  toolsCapability,
} from "@comp/integrations";
import type { GatewayConnection, LocalTool } from "@comp/integrations/gateway";
import {
  type AuthorizationCallback,
  completeAuthorization,
  connectionAuth,
  type Credentials,
  type OAuthClientConfig,
  offersMcpOAuth,
  startAuthorization,
} from "@comp/integrations/oauth";
import {
  exchangeOAuthCode,
  type FetchFn,
  type OAuthClientSecret,
  oauthAuthorizeUrl,
  type OAuthTokens,
  refreshOAuthTokens,
  tokensExpired,
} from "@comp/integrations/oauth-client";
import { publicFetch } from "@comp/integrations/public-fetch";
import type { Tool } from "@modelcontextprotocol/client";
import { symmetricDecrypt } from "better-auth/crypto";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../config.ts";
import { Database } from "./Database.ts";
import { Hub } from "./hub/Hub.ts";
import { Images } from "./Images.ts";
import { ensureVendorLogo, pgVendorLogoStore } from "./vendor-logos.ts";
import { Kv } from "./Kv.ts";
import {
  type AwsSts,
  awsQuickCreateUrl,
  newExternalId,
  ROLE_CHECK_MESSAGES,
  vendorAwsRoleName,
  vendorAwsRoleScript,
  verifyRole,
} from "./connections/aws.ts";
import { createStsClient, StsUnavailable, unconfiguredSts } from "./connections/aws-sts.ts";
import { ConnectionsConfig } from "./connections/config.ts";
import { createSlackApi, type SlackApi, slackTools } from "./connections/slack-tools.ts";
import type {
  ConnectionPatch,
  ConnectionRow,
  ConnectionStore,
  ConnectionTx,
  MemberRole,
} from "./connections/store.ts";
import { pgConnectionStore } from "./connections/store-pg.ts";
import {
  type CredentialSealer,
  createCredentialSealer,
  type LegacyCipher,
  isSealed,
  openCredential,
  sealCredential,
  type StoredCredential,
} from "./credentials.ts";
import { createGoogleAdminClient, type GoogleAdminClient } from "./google-workspace/client.ts";
import { googleWorkspaceTools } from "./google-workspace/tools.ts";
import { ScanQueuePort, type ScanStarter, ScansUnavailable } from "./scans/scans-port.ts";
import { ScanSessionPort } from "./scans/sessions.ts";
import {
  type ApiKeyCheck,
  type ApiKeyChecker,
  apiKeyVerifier,
  createApiKeyChecker,
} from "./connections/api-keys.ts";
import { apiKeyNativeTools } from "./connections/native-tools.ts";
import { connectionScanSessions } from "./connections/scan-sessions.ts";

/**
 * Connections of vendors (spec 9.1.3, 9.1.4, 12). One `connection` row per vendor account: a
 * workspace connection (owners and admins connect it, everyone's agent and workflows use it) or a
 * member's personal one (only they see and use it). Its connect method and capabilities come from
 * the `@comp/integrations` catalog entry.
 *
 * Credentials are sealed (`credentials.ts`). Only this service opens them, in `gatewayConnections`,
 * `stepConnection`, `scanSession` and the Slack channel's lookup; a phase 1 value is sealed again
 * on its first read.
 */

/** Who is acting: the session user and the session's (unverified) active workspace. */
export interface Actor {
  readonly userId: string;
  readonly activeWorkspaceId: string | null;
}

/** The verified gateway caller: a better-auth MCP token's member and workspace. */
export interface GatewayPrincipal {
  readonly userId: string;
  readonly workspaceId: string;
  /** An agent token's own origin: `workflow` for an agent step's session. */
  readonly agentOrigin?: string | undefined;
}

export interface CallbackParams {
  readonly state: string | null;
  readonly code: string | null;
  readonly iss: string | null;
  readonly error: string | null;
}

export type ConnectionError = NotFound | NoActiveWorkspace | Invalid | Forbidden;

type TxId = { readonly txid: number };

/** What a scan job reads (spec 9.1.5): the connection, its provider and its opened credential. */
export interface ScanSession {
  readonly connectionId: string;
  readonly workspaceId: string;
  readonly vendorId: string;
  readonly integration: string;
  readonly provider: ScanCapability["provider"];
  readonly accountKey: string;
  readonly scanIntervalMinutes: number;
  readonly credential: StoredCredential;
}

/** The Slack channel's lookups (`/api/agent/slack`). */
export interface SlackLookups {
  /** The bot token of the team's workspace connection, or null. */
  readonly botToken: (teamId: string) => Promise<string | null>;
  /** The member a Slack user linked (spec 9.1.1), when the link is to one workspace. */
  readonly member: (
    teamId: string,
    slackUserId: string,
  ) => Promise<{ userId: string; workspaceId: string; since: number } | null>;
  /** Link Slack: writes the member's `slack_member` row. */
  readonly link: (
    member: GatewayPrincipal,
    teamId: string,
    slackUserId: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  readonly unlink: (member: GatewayPrincipal) => Promise<void>;
  /** Whether the member linked their Slack user, for Personal settings. */
  readonly linked: (member: GatewayPrincipal) => Promise<boolean>;
}

export interface ConnectionsService {
  readonly list: (actor: Actor) => Effect.Effect<readonly ConnectionInfo[], ConnectionError>;
  readonly catalog: (actor: Actor) => Effect.Effect<readonly CatalogEntry[], ConnectionError>;
  readonly addCustom: (
    actor: Actor,
    input: { name: string; url: string; audience?: "workspace" | "personal" | undefined },
  ) => Effect.Effect<TxId, ConnectionError | UpstreamUnavailable>;
  readonly removeCustom: (actor: Actor, key: string) => Effect.Effect<TxId, ConnectionError>;
  /** Each catalog app's stored logo, by app id; null when there is none. */
  readonly logos: (
    actor: Actor,
  ) => Effect.Effect<Readonly<Record<string, string | null>>, ConnectionError>;
  /** Connect from the vendor sheet (`POST /api/vendors/:id/connect`). */
  readonly start: (
    actor: Actor,
    vendorId: string,
    input: typeof StartConnection.Type,
  ) => Effect.Effect<ConnectionStart, ConnectionError | UpstreamUnavailable>;
  /** Connect from Personal settings (`POST /api/connections`): finds or adds the vendor. */
  readonly startPersonal: (
    actor: Actor,
    input: { readonly integration: string; readonly access?: Access | undefined },
  ) => Effect.Effect<ConnectionStart, ConnectionError | UpstreamUnavailable>;
  /** Finishes an `aws-role` or `api-key` connect after one check against the upstream. */
  readonly complete: (
    actor: Actor,
    connectionId: string,
    input: CompleteConnection,
  ) => Effect.Effect<
    { connection_id: string; txid: number },
    ConnectionError | UpstreamUnavailable
  >;
  readonly update: (
    actor: Actor,
    connectionId: string,
    input: typeof UpdateConnection.Type,
  ) => Effect.Effect<TxId, ConnectionError>;
  readonly disconnect: (actor: Actor, connectionId: string) => Effect.Effect<TxId, ConnectionError>;
  readonly scan: (
    actor: Actor,
    connectionId: string,
  ) => Effect.Effect<{ scan_id: string; active: boolean; txid: number }, ConnectionError>;
  /**
   * The OAuth redirect of `mcp-oauth` and `oauth` entries. The single-use `state` binds it to the
   * start. `userId` is the browser's signed-in user: when there is one it must be the user who
   * started; when there is none (the desktop app's system browser) the state alone decides.
   * Returns the page to send the browser to.
   */
  readonly callback: (userId: string | null, params: CallbackParams) => Effect.Effect<URL>;
  /** This app as an OAuth client of MCP servers; also its Client ID Metadata Document. */
  readonly oauth: OAuthClientConfig;
  /**
   * The gateway's view (spec 9.1.4): the workspace's active connections with tools, plus the
   * caller's own personal ones. Empty for a non-member and for a workflow's agent step.
   */
  readonly gatewayConnections: (
    principal: GatewayPrincipal,
  ) => Promise<readonly GatewayConnection[]>;
  /** One workspace connection with tools, for a workflow step's grant; null when it is not one. */
  readonly stepConnection: (
    workspaceId: string,
    connectionId: string,
  ) => Promise<GatewayConnection | null>;
  /** The workspace connections with tools, for the workflow editor (keyed by connection id). */
  readonly workspaceToolConnections: (workspaceId: string) => Promise<readonly GatewayConnection[]>;
  /**
   * A failed refresh, role assume or upstream sign-in (spec 9.1.3): `needs_reconnect`, the error,
   * and one `vendor.connection_lost`. Tools and scans stop until a reconnect.
   */
  readonly lost: (connectionId: string, code: ConnectionLostCode, error: string) => Promise<void>;
  /**
   * Seals every phase 1 credential again in this format (spec 9.1.3), so no old value stays at
   * rest. The API runs it once at start; a row the old cipher cannot open is left and counted.
   */
  readonly resealLegacy: () => Promise<{ readonly resealed: number; readonly unreadable: number }>;
  /** For a scan job: null unless the connection is active and its entry scans. */
  readonly scanSession: (connectionId: string) => Promise<ScanSession | null>;
  readonly slack: SlackLookups;
}

export interface ConnectionsDependencies {
  readonly store: ConnectionStore;
  readonly kv: KvStore;
  readonly sealer: CredentialSealer;
  /** Opens phase 1 values (better-auth's cipher) so they can be sealed again. */
  readonly legacy: LegacyCipher;
  /** MCP OAuth (and the redirect every OAuth entry returns to). */
  readonly oauth: OAuthClientConfig;
  /** Client ids and secrets of `oauth` entries; a missing one means not set up. */
  readonly oauthClients: Partial<Record<OAuthClientKey, OAuthClientSecret>>;
  /** Personal settings → Connections; the callback returns here. */
  readonly page: URL;
  readonly now: () => Date;
  readonly newState: () => string;
  readonly newId: (prefix: "cnx" | "ccn") => string;
  /** Whether a URL is an MCP server with MCP OAuth (`offersMcpOAuth`). */
  readonly checkServer: (mcpUrl: string) => Promise<boolean>;
  /** Copies a domain's logo into our storage (`ImageCache.logo`). */
  readonly logo: (website: string) => Promise<string | null>;
  /** After a save commits: gives the connection's vendor its logo when it has none yet. */
  readonly vendorLogo?: (workspaceId: string, vendorId: string) => void;
  readonly sts: AwsSts;
  /** Where the CloudFormation template lives; null without AWS connections. */
  readonly aws: { readonly region: string; readonly templateBaseUrl: string } | null;
  readonly scans: ScanStarter;
  /** For token requests and native tools; `fetch` by default. */
  readonly fetch?: FetchFn;
  /** The one read call of an `api-key` entry: the account the values reach, or a refusal. */
  readonly verifyApiKey?: (
    integration: Integration,
    values: Readonly<Record<string, string>>,
  ) => Promise<ApiKeyCheck>;
  /** The catalog; `integrations` by default. */
  readonly entries?: readonly Integration[];
  readonly googleAdmin?: (token: () => Promise<string>) => GoogleAdminClient;
  readonly slackApi?: (token: string) => SlackApi;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (message: string, cause?: unknown) => void;
}

/** A refusal thrown inside a transaction: it rolls back and the caller gets `error`. */
class Refused extends Error {
  constructor(readonly error: ConnectionError) {
    super(error.message);
  }
}

const refuse = (error: ConnectionError) => new Refused(error);
const notFound = (what: string) => refuse(new NotFound({ message: `No ${what} with that id.` }));
const invalid = (message: string) => refuse(new Invalid({ message }));
const forbidden = (message: string) => refuse(new Forbidden({ message }));

const isManager = (role: MemberRole) => role === "owner" || role === "admin";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** A start in progress, sealed in KV until `complete` or the callback. */
const Pending = Schema.Struct({
  workspaceId: Schema.String,
  userId: Schema.String,
  connectionId: Schema.String,
  /** Null: find or add the vendor of the integration when it saves. */
  vendorId: Schema.NullOr(Schema.String),
  integration: Schema.String,
  /** Null when the start left it out: a new connection reads, a reconnect keeps its access. */
  access: Schema.NullOr(Schema.Literals(["read", "write"])),
  reconnect: Schema.Boolean,
  /** `mcp-oauth`: the PKCE verifier and discovery. */
  mcp: Schema.optional(Schema.Unknown),
  /** `aws-role`: the external id this start made. */
  externalId: Schema.optional(Schema.String),
});

type Pending = typeof Pending.Type;

const decodePending = Schema.decodeUnknownOption(Schema.fromJsonString(Pending));

export const PENDING_REDIRECT_SECONDS = 10 * 60;
export const PENDING_ROLE_SECONDS = 60 * 60;
export const TOOLS_CACHE_SECONDS = 10 * 60;

// A stored logo is kept for a month; a miss is retried after a day.
/** Rows `resealLegacy` reads per page. */
const RESEAL_PAGE = 100;

const LOGO_TTL_SECONDS = 30 * 24 * 60 * 60;
const LOGO_MISS_TTL_SECONDS = 24 * 60 * 60;
const logoKey = (domain: string) => `connections:logo:${domain}`;
const redirectKey = (state: string) => `connections:pending:${state}`;
const startKey = (connectionId: string) => `connections:start:${connectionId}`;

/** The tools/list cache of one connection: Redis `comp:connection:tools:<connectionId>`. */
export const toolsCacheKey = (connectionId: string) => `connection:tools:${connectionId}`;

const pendingData = (key: string) => `pending:${key}`;

/** An entry as one connection uses it: its stored integration and its default key. */
interface Resolved {
  readonly entry: Integration;
  /** What `connection.integration` stores: the catalog id or `custom:<connectorId>`. */
  readonly integration: string;
  readonly key: string;
}

function toInfo(row: ConnectionRow): ConnectionInfo {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    vendor_id: row.vendorId,
    integration: row.integration,
    user_id: row.userId,
    key: row.key,
    account_key: row.accountKey,
    access: row.access,
    status: row.status,
    last_error: row.lastError,
    scan_interval_minutes: row.scanIntervalMinutes,
    next_scan_at: row.nextScanAt?.toISOString() ?? null,
    last_scan_at: row.lastScanAt?.toISOString() ?? null,
    connected_by_id: row.connectedById,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** `<base>`, else `<base>-2`, `<base>-3`, … among the workspace's keys. */
export function nextConnectionKey(base: string, taken: ReadonlySet<string>) {
  if (!taken.has(base)) return base;

  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** When the next scheduled scan is due (spec 9.1.5): `max(now, last_scan_at + interval)`. */
export function nextScanAt(lastScanAt: Date | null, intervalMinutes: number, now: Date) {
  if (!lastScanAt) return now;

  return new Date(Math.max(now.getTime(), lastScanAt.getTime() + intervalMinutes * 60_000));
}

const trimError = (text: string) => text.slice(0, ERROR_TEXT_MAX);

/**
 * The connect rules (spec 9.1.3, 12): a workspace entry is connected, reconnected, changed and
 * disconnected by owners and admins; a personal one only by its own member.
 */
export function canManageConnection(
  role: MemberRole,
  userId: string,
  target: { readonly audience: "workspace" | "personal"; readonly ownerId: string | null },
) {
  return target.audience === "workspace" ? isManager(role) : target.ownerId === userId;
}

/** The verified caller, or a refusal. */
async function callerIn(tx: ConnectionTx, actor: Actor) {
  const workspaceId = actor.activeWorkspaceId;

  if (!workspaceId)
    throw refuse(new NoActiveWorkspace({ message: "Choose a workspace you belong to first" }));

  const role = await tx.role(workspaceId, actor.userId);

  if (!role)
    throw refuse(new NoActiveWorkspace({ message: "Choose a workspace you belong to first" }));

  return { workspaceId, userId: actor.userId, role };
}

/** A visible connection: the workspace's, or the caller's own personal one. */
async function visible(tx: ConnectionTx, workspaceId: string, userId: string, id: string) {
  const row = await tx.connection(workspaceId, id);

  if (!row || (row.userId !== null && row.userId !== userId)) throw notFound("connection");

  return row;
}

export function makeConnections(deps: ConnectionsDependencies): ConnectionsService {
  const { store, kv, sealer } = deps;
  const entries = deps.entries ?? integrations;
  const fetchFn = deps.fetch ?? fetch;
  const log = deps.log ?? (() => {});

  const googleAdmin = (token: () => Promise<string>) =>
    deps.googleAdmin ? deps.googleAdmin(token) : createGoogleAdminClient({ token, fetch: fetchFn });

  const slackApi = (token: string) =>
    deps.slackApi ? deps.slackApi(token) : createSlackApi(token, fetchFn);

  const run = <A>(label: string, fn: (tx: ConnectionTx) => Promise<A>) =>
    Effect.tryPromise({ try: () => store.transact(fn), catch: (cause) => cause }).pipe(
      Effect.catch((cause) =>
        cause instanceof Refused
          ? Effect.fail(cause.error)
          : Effect.logError(`connections: ${label} failed`, cause).pipe(
              Effect.andThen(Effect.die(cause)),
            ),
      ),
    );

  /** A catalog id, `custom:<connectorId>` or a custom connector's key, as its entry. */
  const resolve = async (
    tx: ConnectionTx,
    workspaceId: string,
    value: string,
  ): Promise<Resolved | null> => {
    const builtIn = entries.find((entry) => entry.id === value);

    if (builtIn) return { entry: builtIn, integration: builtIn.id, key: builtIn.id };

    const connectorId = customConnectorIdOf(value);
    const connectors = await tx.customConnectors(workspaceId);

    const connector = connectors.find((row) =>
      connectorId ? row.id === connectorId : row.key === value,
    );

    if (!connector) return null;

    return {
      entry: customIntegration(connector),
      integration: customIntegrationId(connector.id),
      key: connector.key,
    };
  };

  const page = (params: Record<string, string>) => {
    const url = new URL(deps.page);

    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    return url;
  };

  const sealPending = (key: string, pending: Pending) =>
    sealer.seal(pendingData(key), JSON.stringify(pending));

  const openPending = async (key: string, sealed: string | null) => {
    if (!sealed) return null;

    const plain = await sealer.open(pendingData(key), sealed).catch(() => null);

    return plain === null ? null : Option.getOrNull(decodePending(plain));
  };

  const dropToolsCache = (connectionId: string) => kv.delete(toolsCacheKey(connectionId));

  /** What a start returns to the browser, by the entry's connect method. Network calls only. */
  const begin = Effect.fn("Connections.begin")(function* (pending: Pending, resolved: Resolved) {
    const { entry } = resolved;
    const connect = entry.connect;

    if (connect.kind === "mcp-oauth") {
      const state = deps.newState();
      const app: McpIntegration = { ...entry, connect };

      const authorization = yield* Effect.tryPromise({
        try: () => startAuthorization(app, deps.oauth, state),
        catch: (cause) => cause,
      }).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning(`connections: ${entry.id} discovery failed`, cause),
        ),
        Effect.mapError(
          () =>
            new UpstreamUnavailable({ message: `${entry.name} could not be reached. Try again.` }),
        ),
      );

      yield* Effect.promise(async () =>
        kv.set(
          redirectKey(state),
          await sealPending(state, { ...pending, mcp: authorization.credentials }),
          PENDING_REDIRECT_SECONDS,
        ),
      );

      return {
        kind: "redirect",
        connection_id: pending.connectionId,
        url: authorization.url.href,
      } satisfies ConnectionStart;
    }

    if (connect.kind === "oauth") {
      const client = deps.oauthClients[connect.client];

      if (!client)
        return yield* new UpstreamUnavailable({
          message: `${entry.name} is not set up for Comp AI yet.`,
        });

      const state = deps.newState();

      yield* Effect.promise(async () =>
        kv.set(redirectKey(state), await sealPending(state, pending), PENDING_REDIRECT_SECONDS),
      );

      return {
        kind: "redirect",
        connection_id: pending.connectionId,
        url: oauthAuthorizeUrl(connect, client, deps.oauth.redirectUrl, state).href,
      } satisfies ConnectionStart;
    }

    const expiresAt = new Date(deps.now().getTime() + PENDING_ROLE_SECONDS * 1000).toISOString();

    if (connect.kind === "aws-role") {
      const principalArn = deps.sts.principalArn;

      if (!principalArn || !deps.aws)
        return yield* new UpstreamUnavailable({
          message: "AWS connections are not set up for Comp AI yet.",
        });

      const externalId = newExternalId();

      yield* Effect.promise(async () =>
        kv.set(
          startKey(pending.connectionId),
          await sealPending(pending.connectionId, { ...pending, externalId }),
          PENDING_ROLE_SECONDS,
        ),
      );

      return {
        kind: "aws-role",
        connection_id: pending.connectionId,
        role_name: vendorAwsRoleName(externalId),
        cloudformation_url: awsQuickCreateUrl({ ...deps.aws, externalId, principalArn }),
        cloudshell_script: vendorAwsRoleScript({ externalId, principalArn }),
        expires_at: expiresAt,
      } satisfies ConnectionStart;
    }

    yield* Effect.promise(async () =>
      kv.set(
        startKey(pending.connectionId),
        await sealPending(pending.connectionId, pending),
        PENDING_ROLE_SECONDS,
      ),
    );

    return {
      kind: "api-key",
      connection_id: pending.connectionId,
      fields: connect.fields.map(({ key, label, secret }) => ({ key, label, secret })),
      expires_at: expiresAt,
    } satisfies ConnectionStart;
  });

  /**
   * Saves a connection after its check: a reconnect of the same row (by id, the member's own
   * personal row, or the workspace row of the same vendor account) or a new row. Records
   * `vendor.connected`. Runs in the caller's transaction.
   */
  const save = async (
    tx: ConnectionTx,
    pending: Pending,
    resolved: Resolved,
    credential: StoredCredential,
    accountKey: string,
    now: Date,
  ) => {
    const role = await tx.role(pending.workspaceId, pending.userId);

    if (!role)
      throw refuse(new NoActiveWorkspace({ message: "You are not a member of this workspace." }));

    const { entry } = resolved;
    const personal = entry.audience === "personal";

    if (!personal && !isManager(role))
      throw forbidden(`Only owners and admins can connect ${entry.name}.`);

    const vendorId =
      pending.vendorId ??
      (await tx.vendorFor(
        pending.workspaceId,
        { integration: resolved.integration, name: entry.name, domain: entry.domain },
        now,
      ));

    const rows = await tx.connections(pending.workspaceId);

    const existing =
      rows.find((row) => pending.reconnect && row.id === pending.connectionId) ??
      rows.find((row) =>
        personal
          ? row.userId === pending.userId && row.integration === resolved.integration
          : row.userId === null && row.vendorId === vendorId && row.accountKey === accountKey,
      );

    const scan = scanCapability(entry);
    const id = existing?.id ?? pending.connectionId;
    const sealed = await sealCredential(sealer, pending.workspaceId, id, credential);

    if (existing) {
      if (existing.userId !== (personal ? pending.userId : null))
        throw forbidden("That connection belongs to someone else.");

      const interval = existing.scanIntervalMinutes ?? scan?.defaultIntervalMinutes ?? null;

      await tx.update(id, {
        credentials: sealed,
        status: "active",
        lastError: null,
        accountKey,
        access: pending.access ?? existing.access,
        connectedById: pending.userId,
        scanIntervalMinutes: scan ? interval : null,
        nextScanAt: scan ? now : null,
        updatedAt: now,
      });
    } else {
      const taken = new Set(rows.filter((row) => row.userId === null).map((row) => row.key));

      await tx.insert({
        id,
        workspaceId: pending.workspaceId,
        vendorId,
        integration: resolved.integration,
        userId: personal ? pending.userId : null,
        key: personal ? resolved.key : nextConnectionKey(resolved.key, taken),
        accountKey,
        access: pending.access ?? "read",
        status: "active",
        lastError: null,
        credentials: sealed,
        scanIntervalMinutes: scan ? scan.defaultIntervalMinutes : null,
        nextScanAt: scan ? now : null,
        lastScanAt: null,
        connectedById: pending.userId,
        createdAt: now,
        updatedAt: now,
      });
    }

    await tx.event(pending.workspaceId, {
      type: "vendor.connected",
      subjectId: vendorId,
      actorUserId: pending.userId,
      payload: { connectionId: id, integration: resolved.integration },
    });

    return { id, scan: scan !== undefined, workspaceId: pending.workspaceId, vendorId };
  };

  /**
   * After a save commits: a fresh tool list, the vendor's logo (a vendor this connection made has
   * none yet), and the first scan of a scan entry.
   */
  const afterSave = async (saved: {
    readonly id: string;
    readonly scan: boolean;
    readonly workspaceId: string;
    readonly vendorId: string;
  }) => {
    const { id: connectionId, scan } = saved;

    deps.vendorLogo?.(saved.workspaceId, saved.vendorId);
    await dropToolsCache(connectionId);

    if (!scan) return;

    await deps.scans.enqueue(connectionId, "connect").catch((cause: unknown) => {
      log(`connections: the first scan of ${connectionId} did not start`, cause);
    });
  };

  const markLost = async (connectionId: string, code: ConnectionLostCode, error: string) => {
    const now = deps.now();

    const { result: changed } = await store.transact(async (tx) => {
      const row = await tx.connectionById(connectionId);

      // Once per failure: a connection that already needs a reconnect records nothing new.
      if (!row || row.status !== "active") return false;

      await tx.update(row.id, {
        status: "needs_reconnect",
        lastError: trimError(error),
        updatedAt: now,
      });

      await tx.event(row.workspaceId, {
        type: "vendor.connection_lost",
        subjectId: row.vendorId,
        dedupeKey: DEDUPE_KEYS.connectionLost(row.id, now),
        payload: { connectionId: row.id, integration: row.integration, code },
      });

      return true;
    });

    if (changed) await dropToolsCache(connectionId);
  };

  const lostLater = (connectionId: string, code: ConnectionLostCode, error: string) => {
    markLost(connectionId, code, error).catch((cause: unknown) =>
      log(`connections: marking ${connectionId} lost failed`, cause),
    );
  };

  /** Opens a row's credential; a phase 1 value is sealed again and written back first. */
  const opened = async (row: ConnectionRow) => {
    const result = await openCredential(
      sealer,
      deps.legacy,
      row.workspaceId,
      row.id,
      row.credentials,
    );

    if (result.resealed) {
      const resealed = result.resealed;

      await store.transact((tx) => tx.update(row.id, { credentials: resealed }));
    }

    return result.credential;
  };

  const persist = async (row: ConnectionRow, credential: StoredCredential) => {
    const sealed = await sealCredential(sealer, row.workspaceId, row.id, credential);

    await store.transact((tx) => tx.update(row.id, { credentials: sealed }));
  };

  /** A token source for an `oauth` connection that refreshes, saves, and reports a lost grant. */
  const oauthToken = (row: ConnectionRow, entry: Integration, start: OAuthTokens) => {
    let tokens = start;
    const connect = entry.connect;

    return async () => {
      if (connect.kind !== "oauth" || !tokensExpired(tokens, deps.now()))
        return tokens.access_token;

      const client = deps.oauthClients[connect.client];

      if (!client) throw new Error(`${entry.name} is not set up for Comp AI`);

      try {
        tokens = await refreshOAuthTokens(connect, client, tokens, fetchFn, deps.now(), entry.id);
      } catch (error) {
        if (error instanceof Error && error.name === "ReconnectRequired")
          lostLater(row.id, "refresh_failed", `${entry.name} no longer accepts the sign-in.`);

        throw error;
      }

      await persist(row, { kind: "oauth", client: connect.client, tokens });

      return tokens.access_token;
    };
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
            if (error instanceof Error && error.name === "ReconnectRequired")
              lostLater(row.id, "signed_out", `${entry.name} signed Comp AI out.`);

            throw error;
          }
        },
      }),
    );

  /** A connection as the gateway calls it, or null when its entry has no tools. */
  const toGateway = async (
    row: ConnectionRow,
    resolved: Resolved,
  ): Promise<GatewayConnection | null> => {
    const { entry } = resolved;
    const tools = toolsCapability(entry);

    if (!tools) return null;

    const credential = await opened(row);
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
        auth: connectionAuth(entry, deps.oauth, stored, async (renewed) => {
          const { codeVerifier: _pending, ...kept } = renewed;

          await persist(row, { kind: "mcp-oauth", ...kept });
        }),
        cache: {
          get: async () => {
            const cached = await kv.get(toolsCacheKey(row.id));
            const listed = cached ? Option.getOrNull(decodeTools(cached)) : null;

            // SAFETY: the cache holds only what `set` wrote: the server's own tools/list answer.
            return listed as readonly Tool[] | null;
          },
          set: async (list) => {
            await kv.set(toolsCacheKey(row.id), JSON.stringify(list), TOOLS_CACHE_SECONDS);
          },
        },
        lost: () =>
          lostLater(row.id, "refresh_failed", `${entry.name} no longer accepts the sign-in.`),
      };
    }

    if (tools.source === "native" && credential.kind === "oauth") {
      const token = oauthToken(row, entry, credential.tokens);

      const native =
        tools.module === "google-workspace"
          ? googleWorkspaceTools(googleAdmin(token))
          : tools.module === "slack"
            ? slackTools(slackApi(await token()))
            : null;

      return native ? { ...base, source: "native", tools: reporting(row, entry, native) } : null;
    }

    if (tools.source === "native" && credential.kind === "api-key") {
      const native = apiKeyNativeTools(tools.module, credential.values, { fetch: fetchFn });

      return native ? { ...base, source: "native", tools: reporting(row, entry, native) } : null;
    }

    return null;
  };

  const usable = async (rows: readonly ConnectionRow[], workspaceId: string) => {
    const connections = await Promise.all(
      rows.map(async (row) => {
        if (row.status !== "active") return null;

        try {
          const resolved = await store
            .transact((tx) => resolve(tx, workspaceId, row.integration))
            .then(({ result }) => result);

          return resolved ? await toGateway(row, resolved) : null;
        } catch (cause) {
          log(`connections: ${row.id} could not be opened`, cause);

          return null;
        }
      }),
    );

    return connections.filter((connection) => connection !== null);
  };

  const finishRedirect = async (
    pending: Pending,
    resolved: Resolved,
    code: string,
    iss: string | null,
  ) => {
    const { entry } = resolved;
    const connect = entry.connect;
    const now = deps.now();
    let credential: StoredCredential;
    let accountKey = "";
    let slackUserId: string | null = null;

    if (connect.kind === "mcp-oauth") {
      const callback: AuthorizationCallback = iss ? { code, iss } : { code };

      const { codeVerifier: _used, ...result } = await completeAuthorization(
        { ...entry, connect },
        deps.oauth,
        // SAFETY: `begin` stored the SDK's own pending `Credentials` here.
        (pending.mcp ?? {}) as Credentials,
        callback,
      );

      credential = { kind: "mcp-oauth", ...result };
    } else if (connect.kind === "oauth") {
      const client = deps.oauthClients[connect.client];

      if (!client) throw new Error(`${entry.name} is not set up`);

      const grant = await exchangeOAuthCode(
        connect,
        client,
        deps.oauth.redirectUrl,
        code,
        fetchFn,
        now,
      );

      credential = { kind: "oauth", client: connect.client, tokens: grant.tokens };
      accountKey = grant.accountKey;
      slackUserId = grant.slackUserId;
    } else {
      throw new Error(`${entry.id} does not connect with a redirect`);
    }

    const { result } = await store.transact(async (tx) => {
      const saved = await save(tx, pending, resolved, credential, accountKey, now);

      // The member who installs Slack is linked at once (spec 9.1.1).
      if (connect.kind === "oauth" && connect.client === "slack" && slackUserId) {
        await tx.linkSlackMember({
          workspaceId: pending.workspaceId,
          userId: pending.userId,
          teamId: accountKey,
          slackUserId,
          createdAt: now,
        });
      }

      return saved;
    });

    await afterSave(result);

    return result;
  };

  return {
    oauth: deps.oauth,

    list: Effect.fn("Connections.list")(function* (actor) {
      const { result } = yield* run("list", async (tx) => {
        const caller = await callerIn(tx, actor);
        const rows = await tx.connections(caller.workspaceId);

        return rows
          .filter((row) => row.userId === null || row.userId === caller.userId)
          .map(toInfo);
      });

      return result;
    }),

    catalog: Effect.fn("Connections.catalog")(function* (actor) {
      const { result } = yield* run("catalog", async (tx) => {
        const caller = await callerIn(tx, actor);
        const customs = await tx.customConnectors(caller.workspaceId);

        return [
          ...entries.map((entry) => ({ entry, custom: false })),
          ...customs.map((connector) => ({ entry: customIntegration(connector), custom: true })),
        ].map(({ entry, custom }) => ({
          id: entry.id,
          name: entry.name,
          domain: entry.domain,
          summary: entry.summary,
          audience: entry.audience,
          custom,
        }));
      });

      return result;
    }),

    addCustom: Effect.fn("Connections.addCustom")(function* (actor, input) {
      const error = connectorNameError(input.name) ?? connectorUrlError(input.url);

      if (error) return yield* new Invalid({ message: error });

      // The owner or admin who adds it picks who connects it; personal by default.
      const connector = {
        id: deps.newId("ccn"),
        key: connectorKey(input.name),
        name: input.name.trim(),
        mcpUrl: new URL(input.url.trim()).href,
        audience: input.audience ?? "personal",
      };

      // Only owners and admins reach the server check.
      yield* run("custom check", async (tx) => {
        const caller = await callerIn(tx, actor);

        if (!isManager(caller.role))
          throw forbidden("Only owners and admins can add a custom connector.");
      });

      const ok = yield* Effect.promise(() => deps.checkServer(connector.mcpUrl));

      if (!ok)
        return yield* new UpstreamUnavailable({
          message: "That URL isn't an MCP server with sign-in (MCP OAuth). Check the URL.",
        });

      const added = yield* run("add custom", async (tx) => {
        const caller = await callerIn(tx, actor);

        if (!isManager(caller.role))
          throw forbidden("Only owners and admins can add a custom connector.");

        if (!(await tx.addCustom(caller.workspaceId, connector, caller.userId, deps.now())))
          throw invalid("There is already a connector with this name");
      });

      return { txid: added.txid };
    }),

    removeCustom: Effect.fn("Connections.removeCustom")(function* (actor, key) {
      const removed = yield* run("remove custom", async (tx) => {
        const caller = await callerIn(tx, actor);

        if (!isManager(caller.role))
          throw forbidden("Only owners and admins can remove a custom connector.");

        const connector = (await tx.customConnectors(caller.workspaceId)).find(
          (row) => row.key === key,
        );

        if (!connector) throw refuse(new NotFound({ message: "No such connector" }));

        const integration = customIntegrationId(connector.id);

        const gone = (await tx.connections(caller.workspaceId)).filter(
          (row) => row.integration === integration,
        );

        await tx.removeCustom(caller.workspaceId, key);

        for (const row of gone) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, in order.
          await tx.event(caller.workspaceId, {
            type: "vendor.disconnected",
            subjectId: row.vendorId,
            actorUserId: caller.userId,
            payload: { connectionId: row.id, integration },
          });
        }

        return gone.map((row) => row.id);
      });

      yield* Effect.promise(() => Promise.all(removed.result.map(dropToolsCache)));

      return { txid: removed.txid };
    }),

    logos: Effect.fn("Connections.logos")(function* (actor) {
      const { result: customs } = yield* run("logos", async (tx) => {
        const caller = await callerIn(tx, actor);

        return tx.customConnectors(caller.workspaceId);
      });

      const apps = [
        // The sign-in mailbox (ADR 0041) shows Google's logo.
        { id: "google-mail", domain: "google.com" },
        ...entries,
        ...customs.map(customIntegration),
      ];

      const pairs = yield* Effect.promise(() =>
        Promise.all(
          apps.map(async (app): Promise<[string, string | null]> => {
            const cached = await kv.get(logoKey(app.domain));

            if (cached !== null) return [app.id, cached === "" ? null : cached];

            const url = await deps.logo(`https://${app.domain}`).catch(() => null);

            await kv.set(
              logoKey(app.domain),
              url ?? "",
              url ? LOGO_TTL_SECONDS : LOGO_MISS_TTL_SECONDS,
            );

            return [app.id, url];
          }),
        ),
      );

      return Object.fromEntries(pairs);
    }),

    start: Effect.fn("Connections.start")(function* (actor, vendorId, input) {
      const { result } = yield* run("start", async (tx) => {
        const caller = await callerIn(tx, actor);
        const vendor = await tx.vendor(caller.workspaceId, vendorId);

        if (!vendor) throw notFound("vendor");

        if (vendor.status === "archived")
          throw invalid("Restore the vendor before you connect it.");

        const resolved = vendor.integration
          ? await resolve(tx, caller.workspaceId, vendor.integration)
          : null;

        if (!resolved) throw invalid(`${vendor.name} has no integration to connect.`);

        let reconnect: ConnectionRow | null = null;

        if (input.connection_id !== undefined) {
          reconnect = await visible(tx, caller.workspaceId, caller.userId, input.connection_id);

          if (reconnect.vendorId !== vendor.id) throw notFound("connection");
        }

        const audience = resolved.entry.audience;

        if (
          !canManageConnection(caller.role, caller.userId, {
            audience,
            ownerId: reconnect ? reconnect.userId : caller.userId,
          })
        )
          throw forbidden(`Only owners and admins can connect ${resolved.entry.name}.`);

        const own =
          audience === "personal" && !reconnect
            ? (await tx.connections(caller.workspaceId)).find(
                (row) => row.userId === caller.userId && row.integration === resolved.integration,
              )
            : undefined;

        const target = reconnect ?? own ?? null;

        return {
          resolved,
          pending: {
            workspaceId: caller.workspaceId,
            userId: caller.userId,
            connectionId: target?.id ?? deps.newId("cnx"),
            vendorId: vendor.id,
            integration: resolved.integration,
            access: input.access ?? null,
            reconnect: target !== null,
          } satisfies Pending,
        };
      });

      return yield* begin(result.pending, result.resolved);
    }),

    startPersonal: Effect.fn("Connections.startPersonal")(function* (actor, input) {
      const { result } = yield* run("start personal", async (tx) => {
        const caller = await callerIn(tx, actor);
        const resolved = await resolve(tx, caller.workspaceId, input.integration);

        if (!resolved) throw refuse(new NotFound({ message: "No such app" }));

        const personal = resolved.entry.audience === "personal";

        if (!personal && !isManager(caller.role))
          throw forbidden(`Only owners and admins can connect ${resolved.entry.name}.`);

        const own = personal
          ? (await tx.connections(caller.workspaceId)).find(
              (row) => row.userId === caller.userId && row.integration === resolved.integration,
            )
          : undefined;

        return {
          resolved,
          pending: {
            workspaceId: caller.workspaceId,
            userId: caller.userId,
            connectionId: own?.id ?? deps.newId("cnx"),
            vendorId: own?.vendorId ?? null,
            integration: resolved.integration,
            access: input.access ?? null,
            reconnect: own !== undefined,
          } satisfies Pending,
        };
      });

      return yield* begin(result.pending, result.resolved);
    }),

    complete: Effect.fn("Connections.complete")(function* (actor, connectionId, input) {
      const pending = yield* Effect.promise(async () =>
        openPending(connectionId, await kv.get(startKey(connectionId))),
      );

      if (
        !pending ||
        pending.userId !== actor.userId ||
        pending.workspaceId !== actor.activeWorkspaceId
      )
        return yield* new NotFound({
          message: "That connect expired or was started by someone else. Start again.",
        });

      const { result: resolved } = yield* run("complete", async (tx) => {
        await callerIn(tx, actor);

        return resolve(tx, pending.workspaceId, pending.integration);
      });

      if (!resolved || resolved.entry.connect.kind !== input.kind)
        return yield* new Invalid({ message: "That connect expects other details." });

      const { entry } = resolved;
      let credential: StoredCredential;
      let accountKey = "";

      if (input.kind === "aws-role") {
        const externalId = pending.externalId;

        if (!externalId) return yield* new Invalid({ message: "Start the connect again." });

        const check = yield* Effect.tryPromise({
          try: () =>
            verifyRole(
              deps.sts,
              input.role_arn,
              externalId,
              deps.sleep ? { sleep: deps.sleep } : {},
            ),
          catch: (cause) =>
            new UpstreamUnavailable({
              message:
                cause instanceof StsUnavailable
                  ? cause.message
                  : "AWS did not answer. Try again in a minute.",
            }),
        });

        if (!check.ok) return yield* new Invalid({ message: ROLE_CHECK_MESSAGES[check.reason] });

        credential = { kind: "aws-role", roleArn: input.role_arn.trim(), externalId };
        accountKey = check.accountId;
      } else {
        const fields = entry.connect.kind === "api-key" ? entry.connect.fields : [];
        const values: Record<string, string> = {};

        for (const field of fields) {
          const value = input.values[field.key]?.trim() ?? "";

          if (value === "" || value.length > 4096)
            return yield* new Invalid({ message: `Enter ${field.label}.` });

          values[field.key] = value;
        }

        const verify = deps.verifyApiKey;

        if (!verify)
          return yield* new UpstreamUnavailable({
            message: `Comp AI can't check ${entry.name} keys yet.`,
          });

        const check = yield* Effect.tryPromise({
          try: () => verify(entry, values),
          catch: () =>
            new UpstreamUnavailable({ message: `${entry.name} could not be reached. Try again.` }),
        });

        if (!check.ok)
          return yield* new Invalid({
            message:
              check.reason === "invalid"
                ? `These are not ${entry.name} keys.`
                : `${entry.name} refused these keys.`,
          });

        credential = { kind: "api-key", values };
        accountKey = check.accountKey;
      }

      const now = deps.now();

      const saved = yield* run("save", (tx) =>
        save(tx, pending, resolved, credential, accountKey, now),
      );

      yield* Effect.promise(async () => {
        await kv.delete(startKey(connectionId));
        await afterSave(saved.result);
      });

      return { connection_id: saved.result.id, txid: saved.txid };
    }),

    update: Effect.fn("Connections.update")(function* (actor, connectionId, input) {
      const now = deps.now();

      const written = yield* run("update", async (tx) => {
        const caller = await callerIn(tx, actor);
        const row = await visible(tx, caller.workspaceId, caller.userId, connectionId);
        const resolved = await resolve(tx, caller.workspaceId, row.integration);
        const workspace = row.userId === null;

        if (workspace && !isManager(caller.role))
          throw forbidden("Only owners and admins can change a workspace connection.");

        if (!workspace && (input.scan_interval_minutes !== undefined || input.paused !== undefined))
          throw invalid("Only workspace connections have a scan interval or a pause.");

        if (
          input.access === undefined &&
          input.scan_interval_minutes === undefined &&
          input.paused === undefined
        )
          throw invalid("Nothing to change.");

        // Only a reconnect brings a lost connection back (spec 9.1.3): a pause and a resume
        // would start its tools and scans again on the same dead credentials.
        if (input.paused !== undefined && row.status === "needs_reconnect")
          throw invalid("Reconnect the connection first.");

        const patch: Mutable<ConnectionPatch> = { updatedAt: now };
        let interval = row.scanIntervalMinutes;

        if (input.access !== undefined) patch.access = input.access;

        if (input.scan_interval_minutes !== undefined) {
          if (!resolved || !scanCapability(resolved.entry))
            throw invalid("This connection has no scans.");

          if (!isScanInterval(input.scan_interval_minutes))
            throw invalid("Scan every 1 hour to 30 days.");

          interval = input.scan_interval_minutes;
          patch.scanIntervalMinutes = interval;
        }

        let status = row.status;

        if (input.paused === true) status = "paused";

        if (input.paused === false && row.status === "paused") status = "active";

        patch.status = status;

        if (
          interval !== null &&
          (input.scan_interval_minutes !== undefined || status !== row.status)
        )
          patch.nextScanAt = nextScanAt(row.lastScanAt, interval, now);

        await tx.update(row.id, patch);

        return { id: row.id, dropCache: input.access !== undefined || status !== row.status };
      });

      if (written.result.dropCache) yield* Effect.promise(() => dropToolsCache(written.result.id));

      return { txid: written.txid };
    }),

    disconnect: Effect.fn("Connections.disconnect")(function* (actor, connectionId) {
      const written = yield* run("disconnect", async (tx) => {
        const caller = await callerIn(tx, actor);
        const row = await visible(tx, caller.workspaceId, caller.userId, connectionId);

        if (row.userId === null && !isManager(caller.role))
          throw forbidden("Only owners and admins can disconnect a workspace connection.");

        // The row and its credentials go; its findings stay, without the connection.
        await tx.remove(row.id);

        await tx.event(caller.workspaceId, {
          type: "vendor.disconnected",
          subjectId: row.vendorId,
          actorUserId: caller.userId,
          payload: { connectionId: row.id, integration: row.integration },
        });
      });

      yield* Effect.promise(() => dropToolsCache(connectionId));

      return { txid: written.txid };
    }),

    scan: Effect.fn("Connections.scan")(function* (actor, connectionId) {
      yield* run("scan", async (tx) => {
        const caller = await callerIn(tx, actor);
        const row = await visible(tx, caller.workspaceId, caller.userId, connectionId);
        const resolved = await resolve(tx, caller.workspaceId, row.integration);

        if (row.userId !== null || !resolved || !scanCapability(resolved.entry))
          throw invalid("This connection has no scans.");

        if (row.status === "paused") throw invalid("Resume the connection to scan it.");

        if (row.status === "needs_reconnect") throw invalid("Reconnect the connection to scan it.");
      });

      const started = yield* Effect.tryPromise({
        try: () => deps.scans.enqueue(connectionId, "manual", actor.userId),
        catch: (cause) =>
          new Invalid({
            message:
              cause instanceof ScansUnavailable
                ? cause.message
                : "The scan could not start. Try again.",
          }),
      });

      return { scan_id: started.scanId, active: started.active, txid: started.txid };
    }),

    callback: Effect.fn("Connections.callback")(function* (userId, params) {
      if (!params.state) return page({ error: "invalid" });

      const state = params.state;

      const pending = yield* Effect.promise(async () =>
        openPending(state, await kv.take(redirectKey(state))),
      );

      if (!pending) return page({ error: "expired" });

      // A different signed-in user can't finish someone else's sign-in.
      if (userId !== null && pending.userId !== userId) return page({ error: "wrong_user" });

      const resolved = yield* Effect.promise(() =>
        store
          .transact((tx) => resolve(tx, pending.workspaceId, pending.integration))
          .then(({ result }) => result),
      );

      if (!resolved) return page({ error: "invalid" });

      const app = resolved.entry.id;

      if (params.error || !params.code)
        return page({ error: params.error === "access_denied" ? "denied" : "failed", app });

      const code = params.code;

      const saved = yield* Effect.tryPromise({
        try: () => finishRedirect(pending, resolved, code, params.iss),
        catch: (cause) => cause,
      }).pipe(
        Effect.tapError((cause) => Effect.logWarning(`connections: ${app} sign-in failed`, cause)),
        Effect.option,
      );

      return Option.isSome(saved)
        ? page({ connected: app, connection: saved.value.id })
        : page({ error: "failed", app });
    }),

    gatewayConnections: async (principal) => {
      // A workflow reaches apps only through a step's app grant on a workspace connection
      // (`stepConnection`, spec 9.1.4 and 10). An agent step's session carries no grant, so it
      // reaches no app: not the workspace's, and never the acting member's personal ones.
      if (principal.agentOrigin === "workflow") return [];

      const { result: rows } = await store.transact(async (tx) => {
        if (!(await tx.role(principal.workspaceId, principal.userId))) return [];

        return (await tx.connections(principal.workspaceId)).filter(
          (row) => row.userId === null || row.userId === principal.userId,
        );
      });

      return usable(rows, principal.workspaceId);
    },

    stepConnection: async (workspaceId, connectionId) => {
      const { result: row } = await store.transact((tx) =>
        tx.connection(workspaceId, connectionId),
      );

      // Personal connections are not grantable (spec 9.1.4).
      if (!row || row.userId !== null) return null;

      const [connection] = await usable([row], workspaceId);

      return connection ?? null;
    },

    workspaceToolConnections: async (workspaceId) => {
      const { result: rows } = await store.transact((tx) => tx.connections(workspaceId));

      return usable(
        rows.filter((row) => row.userId === null),
        workspaceId,
      );
    },

    lost: markLost,

    resealLegacy: async () => {
      const counts = { resealed: 0, unreadable: 0 };
      let after = "";

      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one page after another.
        const { result: ids } = await store.transact((tx) => tx.unsealedIds(after, RESEAL_PAGE));

        if (ids.length === 0) return counts;

        for (const id of ids) {
          after = id;

          // oxlint-disable-next-line no-await-in-loop -- one row at a time, each in its own transaction.
          const { result } = await store.transact(async (tx) => {
            const row = await tx.connectionById(id);

            if (!row || isSealed(row.credentials)) return null;

            const upgraded = await openCredential(
              sealer,
              deps.legacy,
              row.workspaceId,
              row.id,
              row.credentials,
            ).catch(() => null);

            if (!upgraded?.resealed) return "unreadable";

            await tx.update(row.id, { credentials: upgraded.resealed });

            return "resealed";
          });

          if (result) counts[result] += 1;
        }
      }
    },

    scanSession: async (connectionId) => {
      const { result } = await store.transact(async (tx) => {
        const row = await tx.connectionById(connectionId);

        if (!row || row.status !== "active" || row.userId !== null) return null;

        const resolved = await resolve(tx, row.workspaceId, row.integration);
        const scan = resolved ? scanCapability(resolved.entry) : undefined;

        return scan ? { row, scan } : null;
      });

      if (!result) return null;

      const { row, scan } = result;

      return {
        connectionId: row.id,
        workspaceId: row.workspaceId,
        vendorId: row.vendorId,
        integration: row.integration,
        provider: scan.provider,
        accountKey: row.accountKey,
        scanIntervalMinutes: row.scanIntervalMinutes ?? scan.defaultIntervalMinutes,
        credential: await opened(row),
      };
    },

    slack: {
      botToken: async (teamId) => {
        const { result: rows } = await store.transact((tx) =>
          tx.connectionsByAccount("slack", teamId),
        );

        const row = rows
          .filter((candidate) => candidate.userId === null && candidate.status === "active")
          .toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];

        if (!row) return null;

        const credential = await opened(row);

        return credential.kind === "oauth" && credential.client === "slack"
          ? credential.tokens.access_token
          : null;
      },
      member: async (teamId, slackUserId) => {
        const { result } = await store.transact(async (tx) => {
          const links = await tx.slackMembers(teamId, slackUserId);
          const installed = await tx.connectionsByAccount("slack", teamId);

          const usableLinks = [];

          for (const link of links) {
            // oxlint-disable-next-line no-await-in-loop -- one Slack user has one or two links.
            const member = await tx.role(link.workspaceId, link.userId);

            const connected = installed.some(
              (row) =>
                row.workspaceId === link.workspaceId &&
                row.userId === null &&
                row.status === "active",
            );

            if (member && connected) usableLinks.push(link);
          }

          return usableLinks;
        });

        const [link, ...others] = result;

        if (!link || others.length > 0) return null;

        return {
          userId: link.userId,
          workspaceId: link.workspaceId,
          since: link.createdAt.getTime(),
        };
      },
      link: async (member, teamId, slackUserId) => {
        const { result } = await store.transact(async (tx) => {
          if (!(await tx.role(member.workspaceId, member.userId)))
            return { ok: false as const, message: "Choose a workspace you belong to first." };

          const installed = (await tx.connectionsByAccount("slack", teamId)).some(
            (row) => row.workspaceId === member.workspaceId && row.userId === null,
          );

          if (!installed)
            return {
              ok: false as const,
              message:
                "This Slack team is not connected to the workspace. An owner or admin connects Slack on its vendor first.",
            };

          await tx.linkSlackMember({
            workspaceId: member.workspaceId,
            userId: member.userId,
            teamId,
            slackUserId,
            createdAt: deps.now(),
          });

          return { ok: true as const };
        });

        return result;
      },
      unlink: async (member) => {
        await store.transact((tx) => tx.unlinkSlackMember(member.workspaceId, member.userId));
      },
      linked: async (member) => {
        const { result } = await store.transact(async (tx) =>
          (await tx.role(member.workspaceId, member.userId))
            ? tx.slackLinked(member.workspaceId, member.userId)
            : false,
        );

        return result;
      },
    },
  };
}

// The whole tool, so a cached list keeps each tool's description and `readOnlyHint`.
const decodeTools = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        inputSchema: Schema.Unknown,
        annotations: Schema.optional(Schema.Unknown),
      }),
    ),
  ),
);

/** better-auth's AES via `symmetricDecrypt`, keyed by `BETTER_AUTH_SECRET`: phase 1's cipher. */
export function legacyCipher(secret: string): LegacyCipher {
  return { open: (data) => symmetricDecrypt({ key: secret, data }) };
}

/** What `Connections` is built from, besides the scan queue. */
const connectionsDependencies = Effect.gen(function* () {
  const config = yield* AppConfig;
  const extra = yield* ConnectionsConfig;
  const db = yield* Database;
  const hub = yield* Hub;
  const kv = yield* Kv;
  const images = yield* Images;
  const api = config.authUrl;
  const secret = Redacted.value(config.authSecret);

  // Every request to an app's servers resolves the host first and refuses non-public
  // addresses: custom connectors are URLs people type.
  const oauthFetch = publicFetch();

  const oauth: OAuthClientConfig = {
    fetch: oauthFetch,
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

  const sts = Option.match(extra.aws, {
    onSome: (aws) =>
      createStsClient({
        accessKeyId: aws.accessKeyId,
        secretAccessKey: Redacted.value(aws.secretAccessKey),
        region: aws.region,
        principalArn: aws.principalArn,
        otherAccountIds: aws.otherAccountIds,
      }),
    onNone: () => unconfiguredSts,
  });

  const apiKeys = createApiKeyChecker();

  const dependencies: Omit<ConnectionsDependencies, "scans"> & {
    readonly apiKeys: ApiKeyChecker;
  } = {
    store: pgConnectionStore(db, { record: hub.record, wake: hub.wake }),
    kv,
    sealer: createCredentialSealer(secret),
    legacy: legacyCipher(secret),
    oauth,
    oauthClients,
    page: new URL("/settings/connections", config.webOrigin),
    now: () => new Date(),
    newState: () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
    newId: (prefix) =>
      createId(prefix === "cnx" ? ID_PREFIXES.connection : ID_PREFIXES.custom_connector),
    logo: (website) => images.logo(website),
    vendorLogo: (workspaceId, vendorId) =>
      void ensureVendorLogo(
        { store: pgVendorLogoStore(db), logo: images.logo },
        workspaceId,
        vendorId,
      ),
    checkServer: (mcpUrl) => offersMcpOAuth(mcpUrl, oauthFetch),
    sts,
    apiKeys,
    verifyApiKey: apiKeyVerifier(apiKeys),
    aws: Option.match(extra.aws, {
      onSome: (aws) => ({ region: aws.region, templateBaseUrl: aws.templateBaseUrl }),
      onNone: () => null,
    }),
    log: (message, cause) => {
      Effect.runFork(Effect.logWarning(message, cause));
    },
  };

  return dependencies;
});

export class Connections extends Context.Service<Connections, ConnectionsService>()(
  "@comp/api/services/Connections",
) {
  /** Needs the scans' `ScanQueuePort` for a connect's first scan. */
  static readonly live = Layer.effect(
    Connections,
    Effect.gen(function* () {
      const dependencies = yield* connectionsDependencies;
      const scans = yield* ScanQueuePort;
      const connections = makeConnections({ ...dependencies, scans });

      // Phase 1 credentials are sealed again once, at start (spec 9.1.3): the migration has no
      // secret to do it with.
      yield* Effect.forkScoped(
        Effect.tryPromise(() => connections.resealLegacy()).pipe(
          Effect.tap(({ resealed, unreadable }) =>
            resealed + unreadable > 0
              ? Effect.logInfo(
                  `connections: sealed ${resealed} credentials again; ${unreadable} unreadable`,
                )
              : Effect.void,
          ),
          Effect.catch((cause) =>
            Effect.logWarning("connections: sealing credentials again failed", cause),
          ),
        ),
      );

      return connections;
    }),
  ).pipe(Layer.provide([Database.layer, Hub.layer, Kv.layer, Images.layer]));

  /**
   * The scans' `ScanSessionPort` (spec 9.1.5): the connection's credential, opened in the API and
   * turned into short-lived ones for one scan. It needs no scan queue, so the scans can depend on
   * it while `Connections` depends on them.
   */
  static readonly scanSessions = Layer.effect(
    ScanSessionPort,
    Effect.gen(function* () {
      const dependencies = yield* connectionsDependencies;

      const connections = makeConnections({
        ...dependencies,
        scans: {
          enqueue: async () => {
            throw new ScansUnavailable("A scan session queues no scan.");
          },
        },
      });

      return ScanSessionPort.of(
        connectionScanSessions(connections, dependencies.sts, { apiKeys: dependencies.apiKeys }),
      );
    }),
  ).pipe(Layer.provide([Database.layer, Hub.layer, Kv.layer, Images.layer]));
}
