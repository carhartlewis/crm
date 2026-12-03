import { ACTIVE_SCAN_STATUSES, isOneOf } from "@comp/core/compliance";
import {
  customConnectorIdOf,
  customIntegration,
  type Integration,
  integrationById,
  SCAN_INTERVAL_CHOICES,
  scanCapability,
} from "@comp/integrations";
import type { VendorScan } from "./rows.ts";

/**
 * What a member may do with a vendor's connections (spec 9.1.3 and 12), and how a connection
 * reads on the vendor sheet and in the list. Pure, with the clock injected, so tested.
 */

/** The viewer: who they are, and whether they are an owner or admin. */
export interface Viewer {
  readonly userId: string;
  readonly manager: boolean;
}

/** The connection columns these rules read (`ConnectionInfo` as the shape syncs it). */
export interface ConnectionFacts {
  readonly id: string;
  readonly vendor_id: string;
  readonly integration: string;
  readonly user_id: string | null;
  readonly account_key: string;
  readonly status: string;
  readonly scan_interval_minutes: number | null;
  readonly next_scan_at: string | null;
  readonly last_scan_at: string | null;
}

/** A custom connector as the rules need it. */
export interface CustomConnectorFacts {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly mcp_url: string;
  readonly audience: string;
}

/**
 * The catalog entry a vendor's `integration` names: a catalog id, or `custom:<connectorId>` for a
 * workspace custom connector. Undefined when the vendor has none (T3 Code) or the entry is gone.
 */
export function entryOf(
  integration: string | null,
  customConnectors: readonly CustomConnectorFacts[],
): Integration | undefined {
  if (!integration) return undefined;

  const connectorId = customConnectorIdOf(integration);

  if (connectorId === null) return integrationById(integration);

  const connector = customConnectors.find((row) => row.id === connectorId);

  return connector
    ? {
        ...customIntegration({
          key: connector.key,
          name: connector.name,
          mcpUrl: connector.mcp_url,
          audience: connector.audience === "workspace" ? "workspace" : "personal",
        }),
        id: integration,
      }
    : undefined;
}

/**
 * Whether the viewer may start a connect of this entry: owners and admins for a workspace entry,
 * any member for their own personal connection.
 */
export function canConnect(entry: Integration, viewer: Viewer) {
  return entry.audience === "personal" || viewer.manager;
}

/** The header's Connect button reads "Connect", or "Connect your account" for a personal entry. */
export function connectLabel(entry: Integration) {
  return entry.audience === "personal" ? "Connect your account" : "Connect";
}

/** A connection belongs to the workspace when it has no member. */
export const isWorkspaceConnection = (connection: Pick<ConnectionFacts, "user_id">) =>
  connection.user_id === null;

/** The actions a viewer has on one connection (spec 9.1.3). */
export interface ConnectionPermissions {
  readonly see: boolean;
  readonly reconnect: boolean;
  readonly disconnect: boolean;
  readonly changeAccess: boolean;
  readonly changeInterval: boolean;
  readonly pause: boolean;
  readonly scanNow: boolean;
}

const NOTHING: ConnectionPermissions = {
  see: false,
  reconnect: false,
  disconnect: false,
  changeAccess: false,
  changeInterval: false,
  pause: false,
  scanNow: false,
};

export function connectionPermissions(
  connection: Pick<ConnectionFacts, "user_id">,
  entry: Integration | undefined,
  viewer: Viewer,
): ConnectionPermissions {
  const scans = entry !== undefined && scanCapability(entry) !== undefined;

  if (isWorkspaceConnection(connection)) {
    return {
      see: true,
      reconnect: viewer.manager,
      disconnect: viewer.manager,
      changeAccess: viewer.manager,
      changeInterval: viewer.manager && scans,
      pause: viewer.manager,
      scanNow: scans,
    };
  }

  // A personal connection is its member's alone: they reconnect, disconnect and set its access.
  if (connection.user_id !== viewer.userId) return NOTHING;

  return {
    ...NOTHING,
    see: true,
    reconnect: true,
    disconnect: true,
    changeAccess: true,
  };
}

/** The connections a vendor sheet shows: the vendor's workspace ones and the viewer's own. */
export function connectionsOfVendor<C extends ConnectionFacts>(
  connections: readonly C[],
  vendorId: string,
  viewerId: string,
) {
  return connections
    .filter(
      (connection) =>
        connection.vendor_id === vendorId &&
        (connection.user_id === null || connection.user_id === viewerId),
    )
    .toSorted(
      (left, right) =>
        Number(left.user_id !== null) - Number(right.user_id !== null) ||
        left.account_key.localeCompare(right.account_key),
    );
}

/**
 * Whether the header shows Connect: the entry is connectable by the viewer, and there is not yet
 * a connection the viewer would make (the workspace's, or their own for a personal entry). A
 * second AWS account is added from the Connection section.
 */
export function showConnect(
  entry: Integration | undefined,
  connections: readonly Pick<ConnectionFacts, "user_id">[],
  viewer: Viewer,
) {
  if (!entry || !canConnect(entry, viewer)) return false;

  return entry.audience === "personal"
    ? !connections.some((connection) => connection.user_id === viewer.userId)
    : !connections.some(isWorkspaceConnection);
}

/** What the vendor list shows in its Connection column and facet (spec 4.7). */
export type VendorConnectionState = "connected" | "needs_reconnect" | "paused" | "not_connected";

export const VENDOR_CONNECTION_LABELS: Readonly<Record<VendorConnectionState, string>> = {
  connected: "Connected",
  needs_reconnect: "Needs reconnect",
  paused: "Paused",
  not_connected: "Not connected",
};

/**
 * A vendor's connection state for the list: null when it has no integration, else the state that
 * needs the most attention among its connections.
 */
export function vendorConnectionState(
  integration: string | null,
  connections: readonly Pick<ConnectionFacts, "status">[],
): VendorConnectionState | null {
  if (!integration) return null;

  if (connections.length === 0) return "not_connected";

  if (connections.some((connection) => connection.status === "needs_reconnect")) {
    return "needs_reconnect";
  }

  return connections.some((connection) => connection.status === "active") ? "connected" : "paused";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A scan interval as the sheet offers it: "1 h", "6 h", "24 h", "7 d". */
export function intervalLabel(minutes: number) {
  if (minutes % 1440 === 0 && minutes > 1440) return `${minutes / 1440} d`;

  if (minutes % 60 === 0) return `${minutes / 60} h`;

  return `${minutes} min`;
}

/** The Scan every choices, plus the connection's own interval when it is not one of them. */
export function intervalChoices(current: number | null) {
  const choices: number[] = [...SCAN_INTERVAL_CHOICES];

  if (current !== null && !choices.includes(current)) choices.push(current);

  return choices
    .toSorted((left, right) => left - right)
    .map((minutes) => ({ value: String(minutes), label: intervalLabel(minutes) }));
}

/** A coming moment: "in 3h", "in 2d", or "due" once it has passed. */
export function untilTime(iso: string | null, now: number) {
  if (!iso) return null;

  const left = new Date(iso).getTime() - now;

  if (Number.isNaN(left)) return null;

  if (left <= MINUTE) return "due";

  if (left < HOUR) return `in ${Math.ceil(left / MINUTE)}m`;

  if (left < DAY) return `in ${Math.round(left / HOUR)}h`;

  return `in ${Math.round(left / DAY)}d`;
}

/** A moment past: "now", "26m ago", "2h ago", "3d ago". */
export function sinceTime(iso: string | null, now: number) {
  if (!iso) return null;

  const elapsed = now - new Date(iso).getTime();

  if (Number.isNaN(elapsed)) return null;

  if (elapsed < MINUTE) return "now";

  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;

  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;

  return `${Math.floor(elapsed / DAY)}d ago`;
}

/** When the next scheduled scan runs: none while paused or without a scan. */
export function nextScan(connection: ConnectionFacts) {
  return connection.status === "active" && connection.scan_interval_minutes !== null
    ? connection.next_scan_at
    : null;
}

/** The scan of a connection that is queued, running or importing; at most one (spec 9.1.5). */
export function activeScan(scans: readonly VendorScan[], connectionId: string) {
  return scans.find(
    (scan) => scan.connection_id === connectionId && isOneOf(ACTIVE_SCAN_STATUSES, scan.status),
  );
}

/** The newest finished scan of a connection (done or failed). */
export function lastScan(scans: readonly VendorScan[], connectionId: string) {
  return scans
    .filter(
      (scan) =>
        scan.connection_id === connectionId && (scan.status === "done" || scan.status === "failed"),
    )
    .toSorted((left, right) =>
      (right.finished_at ?? right.created_at).localeCompare(left.finished_at ?? left.created_at),
    )[0];
}

/**
 * The vendor sheet's Connection stat (spec 4.7): "Connected · last scan 2h ago", or the state
 * that needs attention. Null when the vendor has no connection the viewer sees.
 */
export function connectionStat(connections: readonly ConnectionFacts[], now: number) {
  if (connections.length === 0) return null;

  const state = vendorConnectionState("any", connections);

  if (state !== "connected") return VENDOR_CONNECTION_LABELS[state ?? "not_connected"];

  const scanned = connections
    .flatMap((connection) => (connection.last_scan_at ? [connection.last_scan_at] : []))
    .toSorted()
    .at(-1);

  return scanned ? `Connected · last scan ${sinceTime(scanned, now)}` : "Connected";
}

/**
 * An IAM role ARN as `complete` takes it, or why not. The account id is the 12 digits; the API
 * checks the role itself.
 */
export function roleArnError(value: string) {
  const arn = value.trim();

  if (arn === "") return "Paste the role's ARN";

  if (!/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/.test(arn)) {
    return "Use the role ARN, such as arn:aws:iam::123456789012:role/CompAI-VendorAccess-…";
  }

  return undefined;
}
