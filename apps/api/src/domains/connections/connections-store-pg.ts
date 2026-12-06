import { CONNECTION_STATUSES, type ConnectionStatus } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { customIntegrationId, type IntegrationAudience, isAccess } from "@comp/integrations";
import { Effect } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { type DbTx, transact } from "../../platform/txid.ts";
import type { HubRecorder } from "../hub/hub-recorder-adapter.ts";
import { SEALED_PREFIX } from "./credentials-adapter.ts";
import type {
  ConnectionRow,
  ConnectionStoreService,
  ConnectionTx,
  MemberRole,
} from "./connections-store.ts";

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

const ROLES: readonly MemberRole[] = ["owner", "admin", "member"];

/** A stored member role: better-auth keeps a comma-separated list; the strongest role counts. */
const strongestRole = (stored: string): MemberRole => {
  const roles = new Set(stored.split(",").map((role) => role.trim()));

  return ROLES.find((role) => roles.has(role)) ?? "member";
};

function pgTx(tx: DbTx, hub: HubRecorder, recorded: () => void): ConnectionTx {
  const orm = tx.orm.public;

  return {
    role: (workspaceId, userId) =>
      storeCall("connections.role", async () => {
        const member = await orm.Member.where({ organizationId: workspaceId, userId }).first();

        return member ? strongestRole(member.role) : null;
      }),
    vendor: (workspaceId, vendorId) =>
      storeCall("connections.vendor", async () => {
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
      }),
    vendorFor: (workspaceId, entry, now) =>
      storeCall("connections.vendorFor", async () => {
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
      }),
    connection: (workspaceId, id) =>
      storeCall("connections.connection", async () => {
        const row = await orm.Connection.where({ id, workspaceId }).first();

        return row ? toRow(row) : null;
      }),
    connectionById: (id) =>
      storeCall("connections.connectionById", async () => {
        const row = await orm.Connection.where({ id }).first();

        return row ? toRow(row) : null;
      }),
    connections: (workspaceId) =>
      storeCall("connections.connections", async () =>
        (await orm.Connection.where({ workspaceId }).all()).map(toRow),
      ),
    unsealedIds: (after, limit) =>
      storeCall("connections.unsealedIds", async () => {
        const rows = await tx.query(
          tx.raw.sql`SELECT id FROM connection
            WHERE credentials NOT LIKE ${`${SEALED_PREFIX}%`} AND id > ${after}
            ORDER BY id LIMIT ${limit}`
            .returnsRow({ id: "pg/text@1" })
            .build(),
        );

        return [...rows].map((row) => row.id);
      }),
    insert: (row) =>
      storeCall("connections.insert", async () => {
        await orm.Connection.create({ ...row });
      }),
    update: (id, patch) =>
      storeCall("connections.update", async () => {
        const row = await orm.Connection.where({ id }).update({ ...patch });

        return row ? toRow(row) : null;
      }),
    remove: (id) =>
      storeCall(
        "connections.remove",
        async () => (await orm.Connection.where({ id }).delete()) !== null,
      ),
    customConnectors: (workspaceId) =>
      storeCall("connections.customConnectors", async () =>
        (await orm.CustomConnector.where({ workspaceId }).all()).map(
          ({ id, key, name, mcpUrl, audience }) => ({
            id,
            key,
            name,
            mcpUrl,
            audience: audienceOf(audience),
          }),
        ),
      ),
    addCustom: (workspaceId, connector, addedById, now) =>
      storeCall("connections.addCustom", async () => {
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
      }),
    removeCustom: (workspaceId, key) =>
      storeCall("connections.removeCustom", async () => {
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
      }),
    linkSlackMember: (row) =>
      storeCall("connections.linkSlackMember", async () => {
        await orm.SlackMember.where({ teamId: row.teamId, slackUserId: row.slackUserId }).delete();
        await orm.SlackMember.create({ ...row });
      }),
    unlinkSlackMember: (workspaceId, userId) =>
      storeCall(
        "connections.unlinkSlackMember",
        async () => (await orm.SlackMember.where({ workspaceId, userId }).deleteAndCount()) > 0,
      ),
    slackMembers: (teamId, slackUserId) =>
      storeCall("connections.slackMembers", async () =>
        (await orm.SlackMember.where({ teamId, slackUserId }).all()).map((row) => ({
          workspaceId: row.workspaceId,
          userId: row.userId,
          teamId: row.teamId,
          slackUserId: row.slackUserId,
          createdAt: row.createdAt,
        })),
      ),
    slackLinked: (workspaceId, userId) =>
      storeCall(
        "connections.slackLinked",
        async () => (await orm.SlackMember.where({ workspaceId, userId }).first()) !== null,
      ),
    connectionsByAccount: (integration, accountKey) =>
      storeCall("connections.connectionsByAccount", async () =>
        (await orm.Connection.where({ integration, accountKey }).all()).map(toRow),
      ),
    event: (workspaceId, event) =>
      storeCall("connections.event", async () => {
        await hub.record(tx, { ...event, workspaceId });
        recorded();
      }),
  };
}

export function pgConnectionStore(db: Db, hub: HubRecorder): ConnectionStoreService {
  return {
    transact: (use) =>
      Effect.suspend(() => {
        let recorded = 0;

        const counted = () => {
          recorded += 1;
        };

        return transact(db, "connections.transact", (tx) => use(pgTx(tx, hub, counted))).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (recorded > 0) hub.wake();
            }),
          ),
        );
      }),
  };
}

/** A stored audience; anything else reads as the safer `personal`. */
const audienceOf = (value: string): IntegrationAudience =>
  value === "workspace" ? "workspace" : "personal";
