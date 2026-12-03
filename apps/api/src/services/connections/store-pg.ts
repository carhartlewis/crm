import { CONNECTION_STATUSES, type ConnectionStatus } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { customIntegrationId, type IntegrationAudience, isAccess } from "@comp/integrations";
import { roleIn } from "../compliance/context.ts";
import type { HubRecorder } from "../compliance/context.ts";
import { SEALED_PREFIX } from "../credentials.ts";
import { type DbTx, transactWithTxid } from "../txid.ts";
import type { ConnectionRow, ConnectionStore, ConnectionTx } from "./store.ts";

/** The Prisma 8 connection store. Events go to the hub's outbox in the same transaction. */

type StoredConnection = Omit<ConnectionRow, "access" | "status"> & {
  readonly access: string;
  readonly status: string;
};

const isStatus = (value: string): value is ConnectionStatus =>
  CONNECTION_STATUSES.some((status) => status === value);

function toRow(row: StoredConnection): ConnectionRow {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    vendorId: row.vendorId,
    integration: row.integration,
    userId: row.userId,
    key: row.key,
    accountKey: row.accountKey,
    access: isAccess(row.access) ? row.access : "read",
    // An unknown status stops tools and scans, as a lost connection does.
    status: isStatus(row.status) ? row.status : "needs_reconnect",
    lastError: row.lastError,
    credentials: row.credentials,
    scanIntervalMinutes: row.scanIntervalMinutes,
    nextScanAt: row.nextScanAt,
    lastScanAt: row.lastScanAt,
    connectedById: row.connectedById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function pgTx(tx: DbTx, hub: HubRecorder, recorded: () => void): ConnectionTx {
  const orm = tx.orm.public;

  return {
    role: (workspaceId, userId) => roleIn(tx, workspaceId, userId),
    vendor: async (workspaceId, vendorId) => {
      const vendor = await orm.Vendor.where({ id: vendorId, workspaceId }).first();

      return vendor
        ? {
            id: vendor.id,
            name: vendor.name,
            domain: vendor.domain,
            integration: vendor.integration,
            status: vendor.status,
          }
        : null;
    },
    vendorFor: async (workspaceId, entry, now) => {
      const matches = await orm.Vendor.where({ workspaceId, domain: entry.domain }).all();
      const match = matches.find((row) => row.status !== "archived") ?? matches[0];

      if (match) return match.id;

      const id = createId(ID_PREFIXES.vendor);

      await orm.Vendor.create({
        id,
        workspaceId,
        name: entry.name,
        domain: entry.domain,
        integration: entry.integration,
        status: "in_review",
        createdAt: now,
        updatedAt: now,
      });

      return id;
    },
    connection: async (workspaceId, id) => {
      const row = await orm.Connection.where({ id, workspaceId }).first();

      return row ? toRow(row) : null;
    },
    connectionById: async (id) => {
      const row = await orm.Connection.where({ id }).first();

      return row ? toRow(row) : null;
    },
    connections: async (workspaceId) =>
      (await orm.Connection.where({ workspaceId }).all()).map(toRow),
    unsealedIds: async (after, limit) => {
      const rows = await tx.query(
        tx.raw.sql`SELECT id FROM connection
          WHERE credentials NOT LIKE ${`${SEALED_PREFIX}%`} AND id > ${after}
          ORDER BY id LIMIT ${limit}`
          .returnsRow({ id: "pg/text@1" })
          .build(),
      );

      return [...rows].map((row) => row.id);
    },
    insert: async (row) => {
      await orm.Connection.create({ ...row });
    },
    update: async (id, patch) => {
      const row = await orm.Connection.where({ id }).update({ ...patch });

      return row ? toRow(row) : null;
    },
    remove: async (id) => (await orm.Connection.where({ id }).delete()) !== null,
    customConnectors: async (workspaceId) =>
      (await orm.CustomConnector.where({ workspaceId }).all()).map(
        ({ id, key, name, mcpUrl, audience }) => ({
          id,
          key,
          name,
          mcpUrl,
          audience: audienceOf(audience),
        }),
      ),
    addCustom: async (workspaceId, connector, addedById, now) => {
      if (await orm.CustomConnector.where({ workspaceId, key: connector.key }).first())
        return false;

      await orm.CustomConnector.create({
        id: connector.id,
        workspaceId,
        key: connector.key,
        name: connector.name,
        mcpUrl: connector.mcpUrl,
        audience: connector.audience,
        addedById,
        createdAt: now,
      });

      return true;
    },
    removeCustom: async (workspaceId, key) => {
      const removed = await orm.CustomConnector.where({ workspaceId, key }).delete();

      if (removed === null) return null;

      // Every connection to it goes too; the agent stops seeing its tools.
      await orm.Connection.where({
        workspaceId,
        integration: customIntegrationId(removed.id),
      }).deleteAndCount();

      return {
        id: removed.id,
        key: removed.key,
        name: removed.name,
        mcpUrl: removed.mcpUrl,
        audience: audienceOf(removed.audience),
      };
    },
    linkSlackMember: async (row) => {
      await orm.SlackMember.where({ teamId: row.teamId, slackUserId: row.slackUserId }).delete();
      await orm.SlackMember.create({ ...row });
    },
    unlinkSlackMember: async (workspaceId, userId) =>
      (await orm.SlackMember.where({ workspaceId, userId }).deleteAndCount()) > 0,
    slackMembers: async (teamId, slackUserId) =>
      (await orm.SlackMember.where({ teamId, slackUserId }).all()).map((row) => ({
        workspaceId: row.workspaceId,
        userId: row.userId,
        teamId: row.teamId,
        slackUserId: row.slackUserId,
        createdAt: row.createdAt,
      })),
    slackLinked: async (workspaceId, userId) =>
      (await orm.SlackMember.where({ workspaceId, userId }).first()) !== null,
    connectionsByAccount: async (integration, accountKey) =>
      (await orm.Connection.where({ integration, accountKey }).all()).map(toRow),
    event: async (workspaceId, event) => {
      await hub.record(tx, { ...event, workspaceId });
      recorded();
    },
  };
}

export function pgConnectionStore(db: Db, hub: HubRecorder): ConnectionStore {
  return {
    transact: async (fn) => {
      let recorded = 0;

      const written = await transactWithTxid(db, (tx) =>
        fn(
          pgTx(tx, hub, () => {
            recorded += 1;
          }),
        ),
      );

      if (recorded > 0) hub.wake();

      return written;
    },
  };
}

/** A stored audience; anything else reads as the safer `personal`. */
const audienceOf = (value: string): IntegrationAudience =>
  value === "workspace" ? "workspace" : "personal";
