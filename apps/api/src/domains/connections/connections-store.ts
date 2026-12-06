import type { ConnectionStatus } from "@comp/core/compliance";
import type { HubEventInput } from "@comp/core/events";
import type { Access, IntegrationAudience } from "@comp/integrations";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import type { Written } from "../../platform/txid.ts";
import { makeHubRecorder } from "../hub/hub-recorder-adapter.ts";
import { pgConnectionStore } from "./connections-store-pg.ts";

/**
 * The connection rows (spec 5.2, 9.1.3) as `Connections` reads and writes them. A connection
 * belongs to a workspace and one vendor; `userId` is set only for a personal connection. Every
 * write runs in one transaction that also records its events (spec 8.1). `connections-store-pg.ts`
 * is the Postgres adapter and `connections-store-memory.ts` the in-memory one for tests.
 */

export type MemberRole = "owner" | "admin" | "member";

export interface ConnectionRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly vendorId: string;
  /** A catalog id, or `custom:<connectorId>`. */
  readonly integration: string;
  readonly userId: string | null;
  /** The tool prefix. */
  readonly key: string;
  readonly accountKey: string;
  readonly access: Access;
  readonly status: ConnectionStatus;
  readonly lastError: string | null;
  /** Sealed (`credentials.ts`); never leaves the API. */
  readonly credentials: string;
  readonly scanIntervalMinutes: number | null;
  readonly nextScanAt: Date | null;
  readonly lastScanAt: Date | null;
  readonly connectedById: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type ConnectionPatch = Partial<
  Pick<
    ConnectionRow,
    | "access"
    | "status"
    | "lastError"
    | "credentials"
    | "accountKey"
    | "scanIntervalMinutes"
    | "nextScanAt"
    | "connectedById"
    | "updatedAt"
  >
>;

export interface VendorRef {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
  /** A catalog id, `custom:<connectorId>`, or a custom connector's key. */
  readonly integration: string | null;
  readonly status: string;
}

export interface CustomConnectorRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly mcpUrl: string;
  /** Who connects it: each member (`personal`), or owners and admins for the company. */
  readonly audience: IntegrationAudience;
}

export interface SlackMemberRow {
  readonly workspaceId: string;
  readonly userId: string;
  readonly teamId: string;
  readonly slackUserId: string;
  readonly createdAt: Date;
}

type Call<A> = Effect.Effect<A, StoreError>;

/** One transaction. */
export interface ConnectionTx {
  readonly role: (workspaceId: string, userId: string) => Call<MemberRole | null>;
  readonly vendor: (workspaceId: string, vendorId: string) => Call<VendorRef | null>;
  /**
   * The workspace vendor whose domain is the entry's, an active one first; else a new one in
   * review (spec 9.1.2).
   */
  readonly vendorFor: (
    workspaceId: string,
    entry: { readonly integration: string; readonly name: string; readonly domain: string },
    now: Date,
  ) => Call<string>;
  readonly connection: (workspaceId: string, id: string) => Call<ConnectionRow | null>;
  /** By id alone: the gateway, the scans and the step tool name a connection by its id. */
  readonly connectionById: (id: string) => Call<ConnectionRow | null>;
  readonly connections: (workspaceId: string) => Call<readonly ConnectionRow[]>;
  /**
   * Ids of rows, in any workspace, whose credentials are not yet sealed in this format (phase 1
   * values), after `after` in id order.
   */
  readonly unsealedIds: (after: string, limit: number) => Call<readonly string[]>;
  readonly insert: (row: ConnectionRow) => Call<void>;
  readonly update: (id: string, patch: ConnectionPatch) => Call<ConnectionRow | null>;
  readonly remove: (id: string) => Call<boolean>;
  readonly customConnectors: (workspaceId: string) => Call<readonly CustomConnectorRow[]>;
  /** False when the workspace already has a connector with this key. */
  readonly addCustom: (
    workspaceId: string,
    connector: CustomConnectorRow,
    addedById: string,
    now: Date,
  ) => Call<boolean>;
  /** The removed connector, or null; its connections go in the same transaction. */
  readonly removeCustom: (workspaceId: string, key: string) => Call<CustomConnectorRow | null>;
  /** Replaces the Slack user's link: one Slack user is one member. */
  readonly linkSlackMember: (row: SlackMemberRow) => Call<void>;
  readonly unlinkSlackMember: (workspaceId: string, userId: string) => Call<boolean>;
  readonly slackMembers: (teamId: string, slackUserId: string) => Call<readonly SlackMemberRow[]>;
  /** Whether a member linked their Slack user in a workspace. */
  readonly slackLinked: (workspaceId: string, userId: string) => Call<boolean>;
  /** Every connection of an integration with this account, in any workspace (Slack's team). */
  readonly connectionsByAccount: (
    integration: string,
    accountKey: string,
  ) => Call<readonly ConnectionRow[]>;
  /** Records an event in this transaction (spec 8.1). */
  readonly event: (workspaceId: string, event: HubEventInput) => Call<void>;
}

export interface ConnectionStoreService {
  /**
   * Runs `use` in one transaction with its txid: a failure of `use` rolls it back. Wakes the hub
   * after a commit that recorded events.
   */
  readonly transact: <A, E, R>(
    use: (tx: ConnectionTx) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<Written<A>, E | StoreError, R>;
}

export class ConnectionStore extends Context.Service<ConnectionStore, ConnectionStoreService>()(
  "@comp/api/connections/ConnectionStore",
) {
  /** The Postgres adapter; events go to the hub's outbox in the same transaction. */
  static readonly layer = Layer.effect(
    ConnectionStore,
    Effect.gen(function* () {
      return pgConnectionStore(yield* Database, yield* makeHubRecorder());
    }),
  );
}
