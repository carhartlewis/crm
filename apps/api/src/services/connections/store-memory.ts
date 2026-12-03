import type { HubEventInput } from "@comp/core/events";
import { isSealed } from "../credentials.ts";
import type {
  ConnectionRow,
  ConnectionStore,
  ConnectionTx,
  CustomConnectorRow,
  MemberRole,
  SlackMemberRow,
  VendorRef,
} from "./store.ts";

/**
 * The connection store in memory, for tests. A transaction works on a copy and keeps it only when
 * it returns, as Postgres would; recorded events land in `events`.
 */

export interface MemoryConnectionState {
  members: { workspaceId: string; userId: string; role: MemberRole }[];
  vendors: (VendorRef & { workspaceId: string })[];
  connections: ConnectionRow[];
  customs: (CustomConnectorRow & { workspaceId: string })[];
  slackMembers: SlackMemberRow[];
  events: (HubEventInput & { workspaceId: string })[];
}

export function createMemoryConnectionStore(seed: Partial<MemoryConnectionState> = {}) {
  let state: MemoryConnectionState = {
    members: seed.members ?? [],
    vendors: seed.vendors ?? [],
    connections: seed.connections ?? [],
    customs: seed.customs ?? [],
    slackMembers: seed.slackMembers ?? [],
    events: seed.events ?? [],
  };

  let txid = 0;
  let vendorIds = 0;
  let wakes = 0;

  const copy = (from: MemoryConnectionState): MemoryConnectionState => ({
    members: [...from.members],
    vendors: [...from.vendors],
    connections: [...from.connections],
    customs: [...from.customs],
    slackMembers: [...from.slackMembers],
    events: [...from.events],
  });

  const txOf = (draft: MemoryConnectionState): ConnectionTx => ({
    role: async (workspaceId, userId) =>
      draft.members.find((member) => member.workspaceId === workspaceId && member.userId === userId)
        ?.role ?? null,
    vendor: async (workspaceId, vendorId) =>
      draft.vendors.find(
        (vendor) => vendor.workspaceId === workspaceId && vendor.id === vendorId,
      ) ?? null,
    vendorFor: async (workspaceId, entry) => {
      const matches = draft.vendors.filter(
        (vendor) => vendor.workspaceId === workspaceId && vendor.domain === entry.domain,
      );

      const match = matches.find((vendor) => vendor.status !== "archived") ?? matches[0];

      if (match) return match.id;

      const id = `vnd_${String(++vendorIds).padStart(24, "0")}`;

      draft.vendors.push({
        id,
        workspaceId,
        name: entry.name,
        domain: entry.domain,
        integration: entry.integration,
        status: "in_review",
      });

      return id;
    },
    connection: async (workspaceId, id) =>
      draft.connections.find((row) => row.workspaceId === workspaceId && row.id === id) ?? null,
    connectionById: async (id) => draft.connections.find((row) => row.id === id) ?? null,
    connections: async (workspaceId) =>
      draft.connections.filter((row) => row.workspaceId === workspaceId),
    unsealedIds: async (after, limit) =>
      draft.connections
        .filter((row) => !isSealed(row.credentials) && row.id > after)
        .map((row) => row.id)
        .toSorted()
        .slice(0, limit),
    insert: async (row) => {
      const clash = draft.connections.some(
        (other) =>
          other.workspaceId === row.workspaceId &&
          (row.userId === null
            ? other.userId === null &&
              (other.key === row.key ||
                (other.vendorId === row.vendorId && other.accountKey === row.accountKey))
            : other.userId === row.userId && other.integration === row.integration),
      );

      // The partial unique indexes of `connection`.
      if (clash) throw new Error("duplicate key value violates unique constraint");

      draft.connections.push(row);
    },
    update: async (id, patch) => {
      const index = draft.connections.findIndex((row) => row.id === id);
      const row = draft.connections[index];

      if (!row) return null;

      const next = { ...row, ...patch };

      draft.connections[index] = next;

      return next;
    },
    remove: async (id) => {
      const before = draft.connections.length;

      draft.connections = draft.connections.filter((row) => row.id !== id);

      return draft.connections.length < before;
    },
    customConnectors: async (workspaceId) =>
      draft.customs.filter((connector) => connector.workspaceId === workspaceId),
    addCustom: async (workspaceId, connector) => {
      if (draft.customs.some((c) => c.workspaceId === workspaceId && c.key === connector.key))
        return false;

      draft.customs.push({ ...connector, workspaceId });

      return true;
    },
    removeCustom: async (workspaceId, key) => {
      const found = draft.customs.find((c) => c.workspaceId === workspaceId && c.key === key);

      if (!found) return null;

      draft.customs = draft.customs.filter((c) => c !== found);
      draft.connections = draft.connections.filter(
        (row) => !(row.workspaceId === workspaceId && row.integration === `custom:${found.id}`),
      );

      return found;
    },
    linkSlackMember: async (row) => {
      draft.slackMembers = [
        ...draft.slackMembers.filter(
          (other) => !(other.teamId === row.teamId && other.slackUserId === row.slackUserId),
        ),
        row,
      ];
    },
    unlinkSlackMember: async (workspaceId, userId) => {
      const before = draft.slackMembers.length;

      draft.slackMembers = draft.slackMembers.filter(
        (row) => !(row.workspaceId === workspaceId && row.userId === userId),
      );

      return draft.slackMembers.length < before;
    },
    slackLinked: async (workspaceId, userId) =>
      draft.slackMembers.some((row) => row.workspaceId === workspaceId && row.userId === userId),
    slackMembers: async (teamId, slackUserId) =>
      draft.slackMembers.filter((row) => row.teamId === teamId && row.slackUserId === slackUserId),
    connectionsByAccount: async (integration, accountKey) =>
      draft.connections.filter(
        (row) => row.integration === integration && row.accountKey === accountKey,
      ),
    event: async (workspaceId, event) => {
      draft.events.push({ ...event, workspaceId });
    },
  });

  const store: ConnectionStore = {
    transact: async (fn) => {
      const draft = copy(state);
      const before = draft.events.length;
      const result = await fn(txOf(draft));

      state = draft;

      if (draft.events.length > before) wakes += 1;

      return { result, txid: ++txid };
    },
  };

  return {
    store,
    get state() {
      return state;
    },
    get wakes() {
      return wakes;
    },
  };
}
