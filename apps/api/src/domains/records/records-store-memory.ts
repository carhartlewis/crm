/** In-memory `RecordStore` for tests (ADR 0062). `updatedAt` follows the Effect `Clock`. */
import { DateTime, Effect, Semaphore } from "effect";
import type { HubRecordInput } from "../hub/hub-store.ts";
import type {
  DealContactRow,
  RecordRow,
  RecordStoreService,
  RecordTable,
  RecordTx,
} from "./records-store.ts";

type Tables = Record<RecordTable, Map<string, RecordRow>>;

const emptyTables = (): Tables => ({
  company: new Map(),
  contact: new Map(),
  deal: new Map(),
  activity: new Map(),
});

const copy = (tables: Tables): Tables => ({
  company: new Map(tables.company),
  contact: new Map(tables.contact),
  deal: new Map(tables.deal),
  activity: new Map(tables.activity),
});

/** The memory store's committed state. */
interface State {
  tables: Tables;
  profileRules: Map<string, string>;
  dealContacts: Map<string, DealContactRow>;
  /** Workflow events recorded by committed transactions only (spec 4.5). */
  workflowEvents: HubRecordInput[];
}

const draftOf = (state: State): State => ({
  tables: copy(state.tables),
  profileRules: new Map(state.profileRules),
  dealContacts: new Map(state.dealContacts),
  workflowEvents: [...state.workflowEvents],
});

/** A text column, or `null`. */
const textOf = (row: RecordRow, key: string) => (row[key] == null ? null : String(row[key]));

/**
 * In-memory `RecordStore` for tests: members are `workspaceId:userId` pairs, `managers` the
 * owners and admins, txids count up, and a transaction whose effect fails leaves the rows
 * unchanged. Transactions run one at a time, as if each held every lock.
 */
export function createMemoryRecordStore(
  members: Iterable<string>,
  managers: Iterable<string> = [],
) {
  const admins = new Set(managers);
  const memberships = new Set(members);
  const permit = Semaphore.makeUnsafe(1);

  let state: State = {
    tables: emptyTables(),
    profileRules: new Map(),
    dealContacts: new Map(),
    workflowEvents: [],
  };

  let txid = 1000;

  const isMember = (workspaceId: string, userId: string) =>
    Effect.sync(() => memberships.has(`${workspaceId}:${userId}`));

  /** The row operations on `draft`, stamping writes with `now`. */
  const txOf = (draft: State, now: Date): RecordTx => {
    const tables = draft.tables;

    const inWorkspace = (table: RecordTable, workspaceId: string, id: string) => {
      const row = tables[table].get(id);

      return row?.["workspaceId"] === workspaceId ? row : null;
    };

    return {
      companyProfiles: (workspace) =>
        Effect.sync(() =>
          tables.company
            .values()
            .filter((row) => row["workspaceId"] === workspace)
            .map((row) => ({
              id: String(row["id"]),
              industry: textOf(row, "industry"),
              country: textOf(row, "country"),
              city: textOf(row, "city"),
              employeeCount: textOf(row, "employeeCount"),
            }))
            .toArray(),
        ),
      renameIndustry: (workspace, previous, next) =>
        Effect.sync(() => {
          for (const [id, row] of tables.company)
            if (row["workspaceId"] === workspace && row["industry"] === previous)
              tables.company.set(id, { ...row, industry: next, updatedAt: now });
        }),
      profileRules: (id) => Effect.sync(() => draft.profileRules.get(id) ?? null),
      canManageProfile: (workspace, user) => Effect.sync(() => admins.has(`${workspace}:${user}`)),
      saveProfileRules: (id, rules) =>
        Effect.sync(() => {
          draft.profileRules.set(id, rules);
        }),
      isMember,
      exists: (table, id) => Effect.sync(() => tables[table].has(id)),
      get: (table, workspaceId, id) => Effect.sync(() => inWorkspace(table, workspaceId, id)),
      insert: (table, row) =>
        Effect.sync(() => {
          tables[table].set(String(row["id"]), { ...row, updatedAt: now });
        }),
      update: (table, workspaceId, id, patch) =>
        Effect.sync(() => {
          const row = inWorkspace(table, workspaceId, id);

          if (!row) return false;

          tables[table].set(id, { ...row, ...patch, updatedAt: now });

          return true;
        }),
      remove: (table, workspaceId, id) =>
        Effect.sync(() => {
          if (!inWorkspace(table, workspaceId, id)) return false;

          tables[table].delete(id);

          // The database cascades: a company takes its deals, a deal its links and activity.
          if (table === "company") {
            for (const [dealId, deal] of tables.deal) {
              if (deal["companyId"] === id) tables.deal.delete(dealId);
            }
          }

          for (const [key, link] of draft.dealContacts) {
            if (link.dealId === id || link.contactId === id) draft.dealContacts.delete(key);
          }

          return true;
        }),
      contactsAt: (workspaceId, companyId) =>
        Effect.sync(() =>
          [...tables.contact.values()].filter(
            (row) => row["workspaceId"] === workspaceId && row["companyId"] === companyId,
          ),
        ),
      contactCandidates: (workspaceId, { email, linkedinHandle, companyId }) =>
        Effect.sync(() =>
          [...tables.contact.values()].filter(
            (row) =>
              row["workspaceId"] === workspaceId &&
              ((email !== null && row["email"] === email) ||
                (linkedinHandle !== null &&
                  String(row["linkedinUrl"] ?? "")
                    .toLowerCase()
                    .includes(`linkedin.com/in/${linkedinHandle}`)) ||
                (companyId !== null && row["companyId"] === companyId)),
          ),
        ),
      // Transactions here already run one at a time.
      lock: () => Effect.void,
      putDealContact: (row) =>
        Effect.sync(() => {
          draft.dealContacts.set(`${row.dealId}:${row.contactId}`, row);
        }),
      removeDealContact: (workspaceId, dealId, contactId) =>
        Effect.sync(() => {
          const key = `${dealId}:${contactId}`;

          return (
            draft.dealContacts.get(key)?.workspaceId === workspaceId &&
            draft.dealContacts.delete(key)
          );
        }),
      event: (event) =>
        Effect.sync(() => {
          draft.workflowEvents.push(event);
        }),
    };
  };

  const store: RecordStoreService = {
    isMember,
    transact: (fn) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          const draft = draftOf(state);
          const result = yield* fn(txOf(draft, yield* DateTime.nowAsDate));

          state = draft;
          txid += 1;

          return { result, txid };
        }),
      ),
    workspacesWithoutProfileRules: () => Effect.succeed([]),
    companiesWithoutLogo: () => Effect.succeed([]),
  };

  return {
    store,
    /** The companies, as the ORM names their fields. */
    rows: () => state.tables.company,
    table: (name: RecordTable) => state.tables[name],
    dealContacts: () => state.dealContacts,
    /** The workflow events committed writes recorded, oldest first. */
    workflowEvents: () => state.workflowEvents,
  };
}
