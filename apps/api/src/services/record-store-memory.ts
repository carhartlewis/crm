import type {
  DealContactRow,
  RecordRow,
  RecordStore,
  RecordTable,
  RecordTx,
} from "./record-store.ts";
import type { WorkflowEventInput } from "./workflow-events.ts";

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

/**
 * In-memory `RecordStore` for tests: members are `workspaceId:userId` pairs, txids count up, a
 * transaction that throws leaves the rows unchanged, and `updatedAt` comes from `now`.
 */
export function createMemoryRecordStore(
  members: Iterable<string>,
  now = () => Date.now(),
  managers: Iterable<string> = [],
) {
  const admins = new Set(managers);
  const memberships = new Set(members);
  let profileRules = new Map<string, string>();
  let tables = emptyTables();
  let dealContacts = new Map<string, DealContactRow>();
  // Workflow events recorded by committed transactions only (spec 4.5).
  let workflowEvents: WorkflowEventInput[] = [];
  let txid = 1000;
  // Transactions run one at a time, as if each held every lock.
  let queue: Promise<unknown> = Promise.resolve();

  const isMember = async (workspaceId: string, userId: string) =>
    memberships.has(`${workspaceId}:${userId}`);

  const store: RecordStore = {
    isMember,
    transact: (fn) => {
      const next = queue.then(() => transactNow(fn));

      queue = next.catch(() => undefined);

      return next;
    },
  };

  async function transactNow<A>(fn: (tx: RecordTx) => Promise<A>) {
    const draft = copy(tables);
    const draftRules = new Map(profileRules);
    const draftLinks = new Map(dealContacts);
    const draftEvents = [...workflowEvents];

    const inWorkspace = (table: RecordTable, workspaceId: string, id: string) => {
      const row = draft[table].get(id);

      return row?.["workspaceId"] === workspaceId ? row : null;
    };

    const tx: RecordTx = {
      companyProfiles: async (workspace) =>
        draft.company
          .values()
          .filter((row) => row["workspaceId"] === workspace)
          .map((row) => {
            const text = (key: string) => (row[key] == null ? null : String(row[key]));

            return {
              id: String(row["id"]),
              industry: text("industry"),
              country: text("country"),
              city: text("city"),
              employeeCount: text("employeeCount"),
            };
          })
          .toArray(),
      renameIndustry: async (workspace, previous, next) => {
        for (const [id, row] of draft.company)
          if (row["workspaceId"] === workspace && row["industry"] === previous)
            draft.company.set(id, { ...row, industry: next });
      },
      profileRules: async (id) => draftRules.get(id) ?? null,
      canManageProfile: async (workspace, user) => admins.has(workspace + ":" + user),
      saveProfileRules: async (id, rules) => {
        draftRules.set(id, rules);
      },
      isMember,
      exists: async (table, id) => draft[table].has(id),
      get: async (table, workspaceId, id) => inWorkspace(table, workspaceId, id),
      insert: async (table, row) => {
        draft[table].set(String(row["id"]), { ...row, updatedAt: now() });
      },
      update: async (table, workspaceId, id, patch) => {
        const row = inWorkspace(table, workspaceId, id);

        if (!row) return false;

        draft[table].set(id, { ...row, ...patch, updatedAt: now() });

        return true;
      },
      remove: async (table, workspaceId, id) => {
        if (!inWorkspace(table, workspaceId, id)) return false;

        draft[table].delete(id);

        // The database cascades: a company takes its deals, a deal its links and activity.
        if (table === "company") {
          for (const [dealId, deal] of draft.deal) {
            if (deal["companyId"] === id) draft.deal.delete(dealId);
          }
        }

        for (const [key, link] of draftLinks) {
          if (link.dealId === id || link.contactId === id) draftLinks.delete(key);
        }

        return true;
      },
      contactsAt: async (workspaceId, companyId) =>
        [...draft.contact.values()].filter(
          (row) => row["workspaceId"] === workspaceId && row["companyId"] === companyId,
        ),
      contactCandidates: async (workspaceId, { email, linkedinHandle, companyId }) =>
        [...draft.contact.values()].filter(
          (row) =>
            row["workspaceId"] === workspaceId &&
            ((email !== null && row["email"] === email) ||
              (linkedinHandle !== null &&
                String(row["linkedinUrl"] ?? "")
                  .toLowerCase()
                  .includes(`linkedin.com/in/${linkedinHandle}`)) ||
              (companyId !== null && row["companyId"] === companyId)),
        ),
      // Transactions here already run one at a time.
      lock: async () => {},
      putDealContact: async (row) => {
        draftLinks.set(`${row.dealId}:${row.contactId}`, row);
      },
      removeDealContact: async (workspaceId, dealId, contactId) => {
        const key = `${dealId}:${contactId}`;

        return draftLinks.get(key)?.workspaceId === workspaceId && draftLinks.delete(key);
      },
      event: async (event) => {
        draftEvents.push(event);
      },
    };

    const result = await fn(tx);

    tables = draft;
    profileRules = draftRules;
    dealContacts = draftLinks;
    workflowEvents = draftEvents;
    txid += 1;

    return { result, txid };
  }

  return {
    store,
    /** The companies, as the ORM names their fields. */
    rows: () => tables.company,
    table: (name: RecordTable) => tables[name],
    dealContacts: () => dealContacts,
    /** The workflow events committed writes recorded, oldest first. */
    workflowEvents: () => workflowEvents,
  };
}

/** The companies-only name older tests use. */
export const createMemoryCompanyStore = createMemoryRecordStore;
