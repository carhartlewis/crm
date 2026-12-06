import type {
  CatalogEntry,
  CompleteConnection,
  ConnectionInfo,
  ConnectionStart,
  Forbidden,
  Invalid,
  NoActiveWorkspace,
  NotFound,
  StartConnection,
  UpdateConnection,
  UpstreamUnavailable,
} from "@comp/core/api";
import type { ConnectionLostCode } from "@comp/core/compliance";
import type { Access, ScanCapability } from "@comp/integrations";
import type { GatewayConnection } from "@comp/integrations/gateway";
import type { OAuthClientConfig } from "@comp/integrations/oauth";
import { Cause, Context, Effect, Layer } from "effect";
import { makeCallback } from "./connect/callback.ts";
import { makeComplete } from "./connect/complete.ts";
import { makeStart } from "./connect/start.ts";
import { ConnectionSettings } from "./connection-settings.ts";
import { makeCredentialReads } from "./credential-reads.ts";
import type { StoredCredential } from "./credentials.ts";
import { makeCustomConnectors } from "./custom-connectors.ts";
import { makeGateway } from "./gateway/gateway.ts";
import { makeManage } from "./manage.ts";
import { makeSlackLookups } from "./slack-lookups.ts";

/**
 * Connections of vendors (spec 9.1.3, 9.1.4, 12). One `connection` row per vendor account: a
 * workspace connection (owners and admins connect it, everyone's agent and workflows use it) or a
 * member's personal one (only they see and use it). Its connect method and capabilities come from
 * the `@comp/integrations` catalog entry.
 *
 * Credentials are sealed (`credentials.ts`). Only this service opens them (`credential-reads.ts`),
 * for the gateway, a step's grant, a scan and the Slack channel; a phase 1 value is sealed again on
 * its first read.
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
  readonly botToken: (teamId: string) => Effect.Effect<string | null>;
  /** The member a Slack user linked (spec 9.1.1), when the link is to one workspace. */
  readonly member: (
    teamId: string,
    slackUserId: string,
  ) => Effect.Effect<{ userId: string; workspaceId: string; since: number } | null>;
  /** Link Slack: writes the member's `slack_member` row. */
  readonly link: (
    member: GatewayPrincipal,
    teamId: string,
    slackUserId: string,
  ) => Effect.Effect<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
  readonly unlink: (member: GatewayPrincipal) => Effect.Effect<void>;
  /** Whether the actor linked their Slack user in their active workspace, for Personal settings. */
  readonly linked: (actor: Actor) => Effect.Effect<boolean, NoActiveWorkspace>;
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
  ) => Effect.Effect<readonly GatewayConnection[]>;
  /** One workspace connection with tools, for a workflow step's grant; null when it is not one. */
  readonly stepConnection: (
    workspaceId: string,
    connectionId: string,
  ) => Effect.Effect<GatewayConnection | null>;
  /** The workspace connections with tools, for the workflow editor (keyed by connection id). */
  readonly workspaceToolConnections: (
    workspaceId: string,
  ) => Effect.Effect<readonly GatewayConnection[]>;
  /**
   * A failed refresh, role assume or upstream sign-in (spec 9.1.3): `needs_reconnect`, the error,
   * and one `vendor.connection_lost`. Tools and scans stop until a reconnect.
   */
  readonly lost: (
    connectionId: string,
    code: ConnectionLostCode,
    error: string,
  ) => Effect.Effect<void>;
  /**
   * Seals every phase 1 credential again in this format (spec 9.1.3), so no old value stays at
   * rest. A row the old cipher cannot open is left and counted.
   */
  readonly resealLegacy: () => Effect.Effect<{
    readonly resealed: number;
    readonly unreadable: number;
  }>;
  /** For a scan job: null unless the connection is active and its entry scans. */
  readonly scanSession: (connectionId: string) => Effect.Effect<ScanSession | null>;
  readonly slack: SlackLookups;
}

export class Connections extends Context.Service<Connections, ConnectionsService>()(
  "@comp/api/connections/Connections",
) {
  /**
   * Requires its ports: `ConnectionStore`, `ConnectionSettings`, `ConnectionUpstreams`, `AwsSts`,
   * `ApiKeyChecker`, `Kv`, and the scans' `ScanQueuePort` for a connect's first scan and Scan now.
   */
  static readonly layer = Layer.effect(
    Connections,
    Effect.gen(function* () {
      const { oauth } = yield* ConnectionSettings;
      const manage = yield* makeManage;
      const custom = yield* makeCustomConnectors;
      const { start, startPersonal } = yield* makeStart;
      const complete = yield* makeComplete;
      const callback = yield* makeCallback;
      const gateway = yield* makeGateway;
      const { resealLegacy, scanSession } = yield* makeCredentialReads;
      const slack = yield* makeSlackLookups;

      return Connections.of({
        ...manage,
        ...custom,
        ...gateway,
        start,
        startPersonal,
        complete,
        callback,
        oauth,
        resealLegacy,
        scanSession,
        slack,
      });
    }),
  );
}

/**
 * Seals phase 1 credentials again once, at start (spec 9.1.3): the migration has no secret to do
 * it with. In the background, in this layer's scope; requires `Connections`.
 */
export const ResealAtStart = Layer.effectDiscard(
  Effect.gen(function* () {
    const connections = yield* Connections;

    yield* Effect.forkScoped(
      connections.resealLegacy().pipe(
        Effect.tap(({ resealed, unreadable }) =>
          resealed + unreadable > 0
            ? Effect.logInfo(
                `connections: sealed ${resealed} credentials again; ${unreadable} unreadable`,
              )
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("connections: sealing credentials again failed", cause),
        ),
      ),
    );
  }),
);
