import { desktopBridge } from "@comp/core/desktop";
import { connectionKeys } from "./connection-logos.ts";
import type { CatalogEntry, ConnectionStart, SlackLinkStatus } from "@comp/core/api";
import { CONNECTIONS_SYNC_PATH, CUSTOM_CONNECTORS_SYNC_PATH } from "@comp/core/api";
import {
  type Access,
  customIntegration,
  customIntegrationId,
  type Integration,
  type IntegrationAudience,
  mcpIntegrations,
} from "@comp/integrations";
import { electricCollectionOptions } from "@tanstack/electric-db-collection";
import { createCollection, useLiveQuery } from "@tanstack/react-db";
import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { request } from "./api-fetch.ts";
import { isoTimestamp, perWorkspace, syncedWrite } from "./sync-collections.ts";

export { connectionKeys, connectionLogosQuery } from "./connection-logos.ts";

/**
 * Connections and custom connectors sync from Postgres through Electric (ADR 0012), so the page
 * reads them locally and a sign-in that finishes in another window shows up on its own. Logos
 * and the app's OAuth stay requests: they are third-party.
 */

/**
 * A workspace connection or one of the caller's own, as Electric syncs it (`ConnectionInfo` in
 * `@comp/core/api`). The API leaves out `credentials`. A type alias, not an interface: TanStack
 * DB rows need an implicit index signature.
 */
export type Connection = {
  readonly id: string;
  readonly workspace_id: string;
  readonly vendor_id: string;
  /** Null for a workspace connection. */
  readonly user_id: string | null;
  /** Catalog id, such as "granola", or `custom:<connectorId>`. */
  readonly integration: string;
  /** The tool prefix. */
  readonly key: string;
  readonly account_key: string;
  readonly access: Access;
  readonly status: "active" | "needs_reconnect" | "paused";
  readonly last_error: string | null;
  readonly scan_interval_minutes: number | null;
  readonly next_scan_at: string | null;
  readonly last_scan_at: string | null;
  readonly connected_by_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

/** A remote MCP server the workspace added, as Electric syncs it. */
export type CustomConnector = {
  readonly id: string;
  readonly workspace_id: string;
  /** Slug of the name: the connection's key (tool prefix). Its integration is `custom:<id>`. */
  readonly key: string;
  readonly name: string;
  readonly mcp_url: string;
  /** `personal` or `workspace`, as the owner or admin who added it picked. */
  readonly audience: string;
  readonly added_by_id: string | null;
  readonly created_at: string;
};

/** Where a table syncs from. The API fixes rows and columns; the workspace keeps caches apart. */
const syncSource = (path: string, workspaceId: string) => ({
  url: new URL(path, window.location.origin).href,
  params: { workspace: workspaceId },
  parser: { timestamptz: isoTimestamp },
});

const createConnections = (workspaceId: string) =>
  createCollection(
    electricCollectionOptions<Connection>({
      id: `connections:${workspaceId}`,
      getKey: (connection) => connection.id,
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- TanStack DB's option name (an Electric "shape").
      shapeOptions: syncSource(CONNECTIONS_SYNC_PATH, workspaceId),
      // Rows are created by the API (an OAuth callback, or `complete`), so there is no insert.
      // Access, scan interval and pause are optimistic until their txid arrives in the stream; a
      // rejection rolls back.
      onUpdate: async ({ transaction, collection }) => {
        const writes = await Promise.all(
          transaction.mutations.map(({ original, changes }) =>
            syncedWrite(
              `/api/connections/${encodeURIComponent(original.id)}`,
              "PATCH",
              connectionPatch(changes, original),
            ),
          ),
        );

        await Promise.all(writes.map(({ txid }) => collection.utils.awaitTxId(txid)));
      },
      // Disconnect deletes the row and its credentials; the vendor's findings stay.
      onDelete: async ({ transaction, collection }) => {
        const writes = await Promise.all(
          transaction.mutations.map(({ original }) =>
            syncedWrite(`/api/connections/${encodeURIComponent(original.id)}`, "DELETE"),
          ),
        );

        await Promise.all(writes.map(({ txid }) => collection.utils.awaitTxId(txid)));
      },
    }),
  );

/**
 * A connection change as `PATCH /api/connections/:id` takes it: the access, the scan interval,
 * and pause as a flag (the API sets the status).
 */
/** A type alias, not an interface: a write body needs an implicit index signature. */
export type ConnectionPatch = {
  access?: Access;
  scan_interval_minutes?: number;
  paused?: boolean;
};

export function connectionPatch(changes: Partial<Connection>, original: Connection) {
  const body: ConnectionPatch = {};

  if (changes.access !== undefined && changes.access !== original.access) {
    body.access = changes.access;
  }

  if (
    changes.scan_interval_minutes !== undefined &&
    changes.scan_interval_minutes !== null &&
    changes.scan_interval_minutes !== original.scan_interval_minutes
  ) {
    body.scan_interval_minutes = changes.scan_interval_minutes;
  }

  if (changes.status === "paused" && original.status !== "paused") body.paused = true;

  if (changes.status === "active" && original.status === "paused") body.paused = false;

  return body;
}

const createCustomConnectors = (workspaceId: string) =>
  createCollection(
    electricCollectionOptions<CustomConnector>({
      id: `custom-connectors:${workspaceId}`,
      getKey: (connector) => connector.id,
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- TanStack DB's option name (an Electric "shape").
      shapeOptions: syncSource(CUSTOM_CONNECTORS_SYNC_PATH, workspaceId),
      // Adding one is not optimistic: the API first checks the server offers MCP OAuth (see
      // `addConnectorMutation`). Removing it also removes everyone's connection to it.
      onDelete: async ({ transaction, collection }) => {
        const writes = await Promise.all(
          transaction.mutations.map(({ original }) =>
            syncedWrite(`/api/connections/custom/${encodeURIComponent(original.key)}`, "DELETE"),
          ),
        );

        await Promise.all(writes.map(({ txid }) => collection.utils.awaitTxId(txid)));
      },
    }),
  );

export type ConnectionsCollection = ReturnType<typeof createConnections>;

export type CustomConnectorsCollection = ReturnType<typeof createCustomConnectors>;

/** The caller's synced connections in a workspace. */
export const connectionsCollection = perWorkspace(createConnections);

/** The workspace's synced custom connectors. */
export const customConnectorsCollection = perWorkspace(createCustomConnectors);

function toEntry(app: Integration, custom: boolean): CatalogEntry {
  const { id, name, domain, summary, audience } = app;

  return { id, name, domain, summary, audience, custom };
}

/**
 * The apps a member connects for themselves here: the built-in MCP apps, then the workspace's
 * personal custom connectors (`custom:<connectorId>`). Workspace entries (AWS, Google Workspace,
 * Slack, workspace custom connectors) connect on their vendor's sheet.
 */
export function catalogOf(custom: readonly CustomConnector[]): readonly CatalogEntry[] {
  return [
    ...mcpIntegrations
      .filter((app) => app.audience === "personal")
      .map((app) => toEntry(app, false)),
    ...custom.flatMap(({ id, key, name, mcp_url, audience }) =>
      audience === "workspace"
        ? []
        : [
            toEntry(
              { ...customIntegration({ key, name, mcpUrl: mcp_url }), id: customIntegrationId(id) },
              true,
            ),
          ],
    ),
  ];
}

/** The connections that are the viewer's own (personal), by integration. */
export function personalConnections(connections: readonly Connection[], userId: string) {
  return new Map(
    connections.flatMap((connection) =>
      connection.user_id === userId ? [[connection.integration, connection] as const] : [],
    ),
  );
}

/** The workspace's Slack connection, when an owner or admin installed Slack (spec 9.1.1). */
export const workspaceSlack = (connections: readonly Connection[]) =>
  connections.find(
    (connection) => connection.user_id === null && connection.integration === "slack",
  );

export const accessLabels: Record<Access, string> = { read: "Read only", write: "Read and write" };

/** An app as ⌘K finds it: connected or not, and where Connections shows it. */
export interface ConnectionHit {
  readonly id: string;
  readonly name: string;
  readonly keywords: readonly string[];
  readonly connected: boolean;
  /** Connections, filtered to this app: under Yours when connected, else Discover to connect it. */
  readonly href: string;
}

/** Every app a member can connect, marked with whether the caller has connected it. */
export function connectionHits(
  catalog: readonly CatalogEntry[],
  connections: readonly Pick<Connection, "integration" | "user_id">[],
  userId: string,
): readonly ConnectionHit[] {
  const connected = new Set(
    connections.flatMap((connection) =>
      connection.user_id === userId ? [connection.integration] : [],
    ),
  );

  return catalog.map(({ id, name, summary, domain }) => {
    const isConnected = connected.has(id);
    const search = new URLSearchParams({ view: isConnected ? "yours" : "discover", q: name });

    return {
      id,
      name,
      keywords: [domain, summary],
      connected: isConnected,
      href: `/settings/connections?${search}`,
    };
  });
}

/** The workspace's apps for ⌘K, live (subscribing starts both syncs). */
export function useConnectionHits(workspaceId: string, userId: string): readonly ConnectionHit[] {
  const { data: connections = [] } = useLiveQuery({
    query: (q) => q.from({ connection: connectionsCollection(workspaceId) }),
  });

  const { data: custom = [] } = useLiveQuery({
    query: (q) =>
      q
        .from({ connector: customConnectorsCollection(workspaceId) })
        .orderBy(({ connector }) => connector.created_at, "asc"),
  });

  return connectionHits(catalogOf(custom), connections, userId);
}

/**
 * Adds a custom connector for the workspace. Settles once the new connector has synced back, so
 * its card is there when the sheet closes. A logo for it is fetched on the next logos refresh.
 */
export const addConnectorMutation = mutationOptions({
  mutationKey: [...connectionKeys.all, "add-custom"],
  mutationFn: async (input: {
    collection: CustomConnectorsCollection;
    name: string;
    url: string;
    audience: IntegrationAudience;
  }) => {
    const { txid } = await syncedWrite("/api/connections/custom", "POST", {
      name: input.name,
      url: input.url,
      audience: input.audience,
    });

    await input.collection.utils.awaitTxId(txid);
  },
  onSettled: (_data, _error, _variables, _result, { client }) =>
    client.invalidateQueries({ queryKey: connectionKeys.all }),
});

/** Removes a custom connector for everyone: gone at once, back if the server refuses. */
export const removeConnectorMutation = mutationOptions({
  mutationKey: [...connectionKeys.all, "remove-custom"],
  mutationFn: async ({
    collection,
    id,
  }: {
    collection: CustomConnectorsCollection;
    id: string;
  }) => {
    await collection.delete(id).when("settled");
  },
});

/**
 * Starts a member's own connection from Personal settings (`POST /api/connections`): the API
 * finds or adds the app's vendor, then the browser leaves for the app's sign-in. In the desktop
 * app the sign-in opens in the system browser; the new connection arrives through sync. So
 * success means "on its way", not "connected".
 */
export const connectMutation = mutationOptions({
  mutationKey: [...connectionKeys.all, "connect"],
  mutationFn: async ({
    integration,
    access,
    beforeRedirect,
  }: {
    integration: string;
    access: Access;
    beforeRedirect?: () => void;
  }) => {
    const started = await request<ConnectionStart>("/api/connections", {
      method: "POST",
      body: JSON.stringify({ integration, access }),
    });

    if (started.kind !== "redirect") throw new Error("Connect this app from its vendor's page.");

    beforeRedirect?.();
    window.location.assign(started.url);
  },
});

/** Changes read/write access: shown at once, rolled back if the server refuses. */
export const setAccessMutation = mutationOptions({
  mutationKey: [...connectionKeys.all, "access"],
  mutationFn: async ({
    collection,
    id,
    access,
  }: {
    collection: ConnectionsCollection;
    id: string;
    access: Access;
  }) => {
    await collection
      .update(id, (draft) => {
        draft.access = access;
      })
      .when("settled");
  },
});

export const disconnectMutation = mutationOptions({
  mutationKey: [...connectionKeys.all, "disconnect"],
  mutationFn: async ({ collection, id }: { collection: ConnectionsCollection; id: string }) => {
    await collection.delete(id).when("settled");
  },
});

/** What the app's sign-in returned with (`?connected=` or `?error=` on /connections). */
export function outcomeMessage(search: { connected?: string; error?: string }, name: string) {
  if (search.connected) return { ok: true, text: `${name} is connected.` };

  switch (search.error) {
    case undefined:
      return null;
    case "denied":
      return { ok: false, text: `${name} was not connected: access was declined.` };
    case "expired":
      return { ok: false, text: "That sign-in expired. Connect again." };
    case "wrong_user":
      return { ok: false, text: "That sign-in was started by another account." };
    default:
      return { ok: false, text: `${name} could not be connected. Try again.` };
  }
}

/** Whether the viewer linked their own Slack user in this workspace (`slack_member` never syncs). */
export const slackLinkQuery = (userId: string, workspaceId: string) =>
  queryOptions({
    queryKey: [...connectionKeys.list(userId, workspaceId), "slack-link"] as const,
    queryFn: () => request<SlackLinkStatus>("/api/slack/link"),
  });

/**
 * Links or unlinks the member's own Slack user to the workspace's Slack (spec 9.1.1): Comp AI
 * answers their direct messages through the team's connection. A member's Slack user is not a
 * connection.
 */
export const slackLinkMutation = mutationOptions({
  mutationKey: [...connectionKeys.all, "slack-link"],
  mutationFn: async (link: boolean) => {
    if (!link) {
      await request("/api/slack/connect", { method: "DELETE" });

      return;
    }

    const desktop = desktopBridge();

    if (desktop) {
      const loop = await desktop.prepareSlack();
      const query = new URLSearchParams({ port: String(loop.port), state: loop.state });

      const { url } = await request<{ url: string }>(`/api/slack/connect?${query}`, {
        method: "POST",
      });

      const handoff = await desktop.authorizeSlack(loop.state, url);
      await request("/api/slack/redeem", { method: "POST", body: JSON.stringify({ handoff }) });

      return;
    }

    const { url } = await request<{ url: string }>("/api/slack/connect", { method: "POST" });
    window.location.assign(url);
  },
  onSettled: (_data, _error, _variables, _result, { client }) =>
    client.invalidateQueries({ queryKey: connectionKeys.all }),
});
