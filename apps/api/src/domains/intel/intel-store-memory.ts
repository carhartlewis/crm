/** In-memory `IntelStore` for tests (ADR 0062). */
import { Effect } from "effect";
import type { JsonValue } from "../records/records-store.ts";
import type {
  BriefRow,
  FactRow,
  IntelStoreService,
  IntelTx,
  RecordRef,
  RecordTable,
} from "./intel-store.ts";

/** A record row as the fake keeps it. */
export interface FakeRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly companyId?: string | null;
  readonly lastActivityAt?: Date | null;
  readonly enrichmentStatus?: string;
  readonly enrichedAt?: Date | null;
  readonly enrichmentError?: string | null;
  /** How a contact arrived; `manual` when left out. */
  readonly source?: string;
  /** A contact's fact columns (`title`, `image_url` …), by column name. */
  readonly values?: Readonly<Record<string, string | null>>;
}

export interface FakeActivity {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: string;
  readonly source: string;
  readonly subject: string;
  readonly body: string | null;
  readonly occurredAt: Date;
  readonly companyId: string | null;
  readonly contactId: string | null;
  readonly dealId: string | null;
  readonly externalUrl: string | null;
  readonly meta: JsonValue;
  readonly createdById: string;
  readonly emailThreadId: string | null;
  readonly calendarEventId: string | null;
}

interface FactState extends FactRow {
  readonly decidedById?: string | null;
  readonly decidedAt?: Date | null;
}

interface State {
  records: Record<RecordTable, Map<string, FakeRecord>>;
  facts: Map<string, FactState>;
  briefs: Map<string, BriefRow>;
  activities: Map<string, FakeActivity>;
}

const clone = (state: State): State => ({
  records: {
    company: new Map(state.records.company),
    contact: new Map(state.records.contact),
    deal: new Map(state.records.deal),
  },
  facts: new Map(state.facts),
  briefs: new Map(state.briefs),
  activities: new Map(state.activities),
});

/** The transaction's row operations over a draft of the state. */
function memoryTx(draft: State, memberships: ReadonlySet<string>): IntelTx {
  const inWorkspace = (table: RecordTable, workspaceId: string, id: string) => {
    const row = draft.records[table].get(id);

    return row?.workspaceId === workspaceId ? row : null;
  };

  const factsWhere = (workspaceId: string, contactId: string, field: string, status: string) =>
    [...draft.facts.values()].filter(
      (fact) =>
        fact.workspaceId === workspaceId &&
        fact.contactId === contactId &&
        fact.field === field &&
        fact.status === status,
    );

  return {
    isMember: (workspaceId, userId) =>
      Effect.sync(() => memberships.has(`${workspaceId}:${userId}`)),
    record: (table, workspaceId, id) =>
      Effect.sync((): RecordRef | null => {
        const row = inWorkspace(table, workspaceId, id);

        if (!row) return null;

        return {
          companyId: table === "company" ? row.id : (row.companyId ?? null),
          lastActivityAt: row.lastActivityAt ?? null,
        };
      }),
    touch: (table, workspaceId, id, at) =>
      Effect.sync(() => {
        const row = inWorkspace(table, workspaceId, id);

        if (row && (!row.lastActivityAt || row.lastActivityAt < at)) {
          draft.records[table].set(id, { ...row, lastActivityAt: at });
        }
      }),
    fact: (workspaceId, id) =>
      Effect.sync(() => {
        const fact = draft.facts.get(id);

        return fact?.workspaceId === workspaceId ? fact : null;
      }),
    factIds: (workspaceId, contactId, field, status) =>
      Effect.sync(() => factsWhere(workspaceId, contactId, field, status).map((fact) => fact.id)),
    factValues: (workspaceId, contactId, field, status) =>
      Effect.sync(() =>
        factsWhere(workspaceId, contactId, field, status).map((fact) => fact.value),
      ),
    contactSource: (workspaceId, contactId) =>
      Effect.sync(() => {
        const row = inWorkspace("contact", workspaceId, contactId);

        return row ? (row.source ?? "manual") : null;
      }),
    contactValue: (workspaceId, contactId, field) =>
      Effect.sync(
        () => inWorkspace("contact", workspaceId, contactId)?.values?.[field]?.trim() || null,
      ),
    setContactValue: (workspaceId, contactId, field, value, extra = {}) =>
      Effect.sync(() => {
        const row = inWorkspace("contact", workspaceId, contactId);

        if (row) {
          draft.records.contact.set(contactId, {
            ...row,
            ...extra,
            values: { ...row.values, [field]: value },
          });
        }
      }),
    insertFact: (row) =>
      Effect.sync(() => {
        draft.facts.set(row.id, row);
      }),
    updateFact: (workspaceId, id, patch) =>
      Effect.sync(() => {
        const fact = draft.facts.get(id);

        if (fact?.workspaceId === workspaceId) draft.facts.set(id, { ...fact, ...patch });
      }),
    putBrief: (row) =>
      Effect.sync(() => {
        draft.briefs.set(row.contactId, row);
      }),
    activityBy: (workspaceId, key, value) =>
      Effect.sync(
        () =>
          [...draft.activities.values()].find(
            (activity) => activity.workspaceId === workspaceId && activity[key] === value,
          )?.id ?? null,
      ),
    insertActivity: (row) =>
      Effect.sync(() => {
        draft.activities.set(row.id, row);
      }),
    updateActivity: (workspaceId, id, row) =>
      Effect.sync(() => {
        const activity = draft.activities.get(id);

        if (activity?.workspaceId === workspaceId) {
          draft.activities.set(id, { ...activity, ...row });
        }
      }),
  };
}

/**
 * In-memory `IntelStore` for tests: members are `workspaceId:userId` pairs, txids count up, and a
 * transaction whose effect fails leaves everything unchanged.
 */
export function createMemoryIntelStore(members: Iterable<string>) {
  const memberships = new Set(members);

  let state: State = {
    records: { company: new Map(), contact: new Map(), deal: new Map() },
    facts: new Map(),
    briefs: new Map(),
    activities: new Map(),
  };

  let txid = 2000;

  const store: IntelStoreService = {
    transact: (f) =>
      Effect.suspend(() => {
        const draft = clone(state);

        return f(memoryTx(draft, memberships)).pipe(
          Effect.map((result) => {
            state = draft;
            txid += 1;

            return { result, txid };
          }),
        );
      }),
  };

  return {
    store,
    /** Adds a company, contact or deal row. */
    seed: (table: RecordTable, row: FakeRecord) => {
      state.records[table].set(row.id, row);
    },
    record: (table: RecordTable, id: string) => state.records[table].get(id),
    facts: () => [...state.facts.values()],
    brief: (contactId: string) => state.briefs.get(contactId),
    activities: () => [...state.activities.values()],
  };
}
