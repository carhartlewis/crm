import type { HubEventInput } from "@comp/core/events";
import { Effect } from "effect";
import { StoreError } from "../../platform/failures.ts";
import { isSealed } from "./credentials.ts";
import type {
  ConnectionRow,
  ConnectionStoreService,
  ConnectionTx,
  CustomConnectorRow,
  MemberRole,
  SlackMemberRow,
  VendorRef,
} from "./connections-store.ts";

/**
 * The connection store in memory, for tests. A transaction works on a copy and keeps it only when
 * its effect succeeds, as Postgres would; recorded events land in `events`.
 */

export interface MemoryConnectionState {
  members: { workspaceId: string; userId: string; role: MemberRole }[];
  vendors: (VendorRef & { workspaceId: string })[];
  connections: ConnectionRow[];
  customs: (CustomConnectorRow & { workspaceId: string })[];
  slackMembers: SlackMemberRow[];
  events: (HubEventInput & { workspaceId: string })[];
}

/** The partial unique indexes of `connection`: one key and one account per vendor. */
function clashes(rows: readonly ConnectionRow[], row: ConnectionRow) {
  return rows.some(
    (other) =>
      other.workspaceId === row.workspaceId &&
      (row.userId === null
        ? other.userId === null &&
          (other.key === row.key ||
            (other.vendorId === row.vendorId && other.accountKey === row.accountKey))
        : other.userId === row.userId && other.integration === row.integration),
  );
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
    role: (workspaceId, userId) =>
      Effect.sync(
        () =>
          draft.members.find(
            (member) => member.workspaceId === workspaceId && member.userId === userId,
          )?.role ?? null,
      ),
    vendor: (workspaceId, vendorId) =>
      Effect.sync(
        () =>
          draft.vendors.find(
            (vendor) => vendor.workspaceId === workspaceId && vendor.id === vendorId,
          ) ?? null,
      ),
    vendorFor: (workspaceId, entry) =>
      Effect.sync(() => {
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
      }),
    connection: (workspaceId, id) =>
      Effect.sync(
        () =>
          draft.connections.find((row) => row.workspaceId === workspaceId && row.id === id) ?? null,
      ),
    connectionById: (id) =>
      Effect.sync(() => draft.connections.find((row) => row.id === id) ?? null),
    connections: (workspaceId) =>
      Effect.sync(() => draft.connections.filter((row) => row.workspaceId === workspaceId)),
    unsealedIds: (after, limit) =>
      Effect.sync(() =>
        draft.connections
          .filter((row) => !isSealed(row.credentials) && row.id > after)
          .map((row) => row.id)
          .toSorted()
          .slice(0, limit),
      ),
    insert: (row) =>
      clashes(draft.connections, row)
        ? Effect.fail(
            new StoreError({
              operation: "connections.insert",
              cause: new Error("duplicate key value violates unique constraint"),
            }),
          )
        : Effect.sync(() => {
            draft.connections.push(row);
          }),
    update: (id, patch) =>
      Effect.sync(() => {
        const index = draft.connections.findIndex((row) => row.id === id);
        const row = draft.connections[index];

        if (!row) return null;

        const next = { ...row, ...patch };

        draft.connections[index] = next;

        return next;
      }),
    remove: (id) =>
      Effect.sync(() => {
        const before = draft.connections.length;

        draft.connections = draft.connections.filter((row) => row.id !== id);

        return draft.connections.length < before;
      }),
    customConnectors: (workspaceId) =>
      Effect.sync(() => draft.customs.filter((connector) => connector.workspaceId === workspaceId)),
    addCustom: (workspaceId, connector) =>
      Effect.sync(() => {
        if (draft.customs.some((c) => c.workspaceId === workspaceId && c.key === connector.key))
          return false;

        draft.customs.push({ ...connector, workspaceId });

        return true;
      }),
    removeCustom: (workspaceId, key) =>
      Effect.sync(() => {
        const found = draft.customs.find((c) => c.workspaceId === workspaceId && c.key === key);

        if (!found) return null;

        draft.customs = draft.customs.filter((c) => c !== found);
        draft.connections = draft.connections.filter(
          (row) => !(row.workspaceId === workspaceId && row.integration === `custom:${found.id}`),
        );

        return found;
      }),
    linkSlackMember: (row) =>
      Effect.sync(() => {
        draft.slackMembers = [
          ...draft.slackMembers.filter(
            (other) => !(other.teamId === row.teamId && other.slackUserId === row.slackUserId),
          ),
          row,
        ];
      }),
    unlinkSlackMember: (workspaceId, userId) =>
      Effect.sync(() => {
        const before = draft.slackMembers.length;

        draft.slackMembers = draft.slackMembers.filter(
          (row) => !(row.workspaceId === workspaceId && row.userId === userId),
        );

        return draft.slackMembers.length < before;
      }),
    slackLinked: (workspaceId, userId) =>
      Effect.sync(() =>
        draft.slackMembers.some((row) => row.workspaceId === workspaceId && row.userId === userId),
      ),
    slackMembers: (teamId, slackUserId) =>
      Effect.sync(() =>
        draft.slackMembers.filter(
          (row) => row.teamId === teamId && row.slackUserId === slackUserId,
        ),
      ),
    connectionsByAccount: (integration, accountKey) =>
      Effect.sync(() =>
        draft.connections.filter(
          (row) => row.integration === integration && row.accountKey === accountKey,
        ),
      ),
    event: (workspaceId, event) =>
      Effect.sync(() => {
        draft.events.push({ ...event, workspaceId });
      }),
  });

  const store: ConnectionStoreService = {
    transact: (use) =>
      Effect.suspend(() => {
        const draft = copy(state);
        const before = draft.events.length;

        return use(txOf(draft)).pipe(
          Effect.map((result) => {
            state = draft;

            if (draft.events.length > before) wakes += 1;

            return { result, txid: ++txid };
          }),
        );
      }),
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
