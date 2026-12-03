import type { ConnectionStatus } from "@comp/core/compliance";
import type { HubEventInput } from "@comp/core/events";
import type { Access, IntegrationAudience } from "@comp/integrations";
import type { Written } from "../txid.ts";

/**
 * The connection rows (spec 5.2, 9.1.3) as `Connections` reads and writes them. A connection
 * belongs to a workspace and one vendor; `userId` is set only for a personal connection. Every
 * write runs in one transaction that also records its events (spec 8.1).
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

/** One transaction. */
export interface ConnectionTx {
  role(workspaceId: string, userId: string): Promise<MemberRole | null>;
  vendor(workspaceId: string, vendorId: string): Promise<VendorRef | null>;
  /**
   * The workspace vendor whose domain is the entry's, an active one first; else a new one in
   * review (spec 9.1.2).
   */
  vendorFor(
    workspaceId: string,
    entry: { readonly integration: string; readonly name: string; readonly domain: string },
    now: Date,
  ): Promise<string>;
  connection(workspaceId: string, id: string): Promise<ConnectionRow | null>;
  /** By id alone: the gateway, the scans and the step tool name a connection by its id. */
  connectionById(id: string): Promise<ConnectionRow | null>;
  connections(workspaceId: string): Promise<readonly ConnectionRow[]>;
  /**
   * Ids of rows, in any workspace, whose credentials are not yet sealed in this format (phase 1
   * values), after `after` in id order.
   */
  unsealedIds(after: string, limit: number): Promise<readonly string[]>;
  insert(row: ConnectionRow): Promise<void>;
  update(id: string, patch: ConnectionPatch): Promise<ConnectionRow | null>;
  remove(id: string): Promise<boolean>;
  customConnectors(workspaceId: string): Promise<readonly CustomConnectorRow[]>;
  /** False when the workspace already has a connector with this key. */
  addCustom(
    workspaceId: string,
    connector: CustomConnectorRow,
    addedById: string,
    now: Date,
  ): Promise<boolean>;
  /** The removed connector, or null; its connections go in the same transaction. */
  removeCustom(workspaceId: string, key: string): Promise<CustomConnectorRow | null>;
  /** Replaces the Slack user's link: one Slack user is one member. */
  linkSlackMember(row: SlackMemberRow): Promise<void>;
  unlinkSlackMember(workspaceId: string, userId: string): Promise<boolean>;
  slackMembers(teamId: string, slackUserId: string): Promise<readonly SlackMemberRow[]>;
  /** Whether a member linked their Slack user in a workspace. */
  slackLinked(workspaceId: string, userId: string): Promise<boolean>;
  /** Every connection of an integration with this account, in any workspace (Slack's team). */
  connectionsByAccount(integration: string, accountKey: string): Promise<readonly ConnectionRow[]>;
  /** Records an event in this transaction (spec 8.1). */
  event(workspaceId: string, event: HubEventInput): Promise<void>;
}

export interface ConnectionStore {
  /** Runs `fn` in one transaction with its txid; wakes the hub after a commit that recorded events. */
  transact<A>(fn: (tx: ConnectionTx) => Promise<A>): Promise<Written<A>>;
}
