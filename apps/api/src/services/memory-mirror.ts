import type { Db } from "@comp/core/db";
import type { MemoryFactRow, MemoryRows, MemorySourceRow } from "@comp/core/memory";
import type { Pool } from "pg";
import { transactWithTxid } from "./txid.ts";

/** Who a copied memory is about: at most one record id is set, none for the workspace's own. */
export interface CopyOwner {
  readonly workspaceId: string;
  readonly companyId: string | null;
  readonly contactId: string | null;
  readonly dealId: string | null;
}

/**
 * The copy of each memory that Electric syncs (ADR 0017, 0037): `memory_source` rows keyed by
 * `copiedSourceId`, and `memory_fact` rows keyed by Supermemory's fact ids. The Memory service is
 * its only writer. Prisma in production, a fake in tests.
 */
export interface MemoryMirror {
  /**
   * Makes the copy of one memory equal `rows`, in one transaction: new and changed rows are
   * written, missing ones deleted. Rows that did not change are left alone, so Electric sends
   * nothing for them. A pending note (`keepsPending`) missing from `rows` stays: the store may not
   * list it yet. Returns how many it kept, so the job reads again until the store has them.
   */
  replace(owner: CopyOwner, rows: MemoryRows, now: Date): Promise<number>;
  /**
   * Writes a member's note as a processing source before the store has it, so it shows at once
   * (optimistic, like CRM records), and returns the write's txid. Null when the id is taken.
   */
  addPending(owner: CopyOwner, source: MemorySourceRow, now: Date): Promise<number | null>;
  /** Flags one memory's facts as forgotten at once, such as a fact a member forgot. */
  forget(owner: CopyOwner, factIds: readonly string[]): Promise<void>;
  /** Drops a source and, by cascade, its facts at once, such as a source a member deleted. */
  removeSource(workspaceId: string, sourceId: string): Promise<void>;
  /** Memories with no copied source: every workspace's own, and its live companies, contacts and deals. */
  uncopied(): Promise<readonly CopyOwner[]>;
  /** The workspace's memories with a copied source still processing, each once. */
  unsettled(workspaceId: string): Promise<readonly CopyOwner[]>;
}

const time = (iso: string) => new Date(iso);

/** How long a pending note may be missing from the store before a copy drops it. */
export const PENDING_GRACE_MS = 2 * 60_000;

/**
 * Whether a copy keeps a source the store did not list: a note written to the copy first
 * (`addPending`) is still processing for up to PENDING_GRACE_MS while the store write runs. After
 * that the store is the truth again, so a note whose write failed goes.
 */
export const keepsPending = (
  row: { kind: string | null; status: string; createdAt: Date },
  now: Date,
) =>
  // Only member notes are written to the copy first; other sources follow the store at once.
  row.kind === "member_note" &&
  row.status === "processing" &&
  now.getTime() - row.createdAt.getTime() < PENDING_GRACE_MS;

function sameSource(row: SourceValues, source: SourceValues) {
  return (
    row.kind === source.kind &&
    row.title === source.title &&
    row.summary === source.summary &&
    row.status === source.status &&
    row.createdAt.getTime() === source.createdAt.getTime() &&
    row.updatedAt.getTime() === source.updatedAt.getTime()
  );
}

function sameFact(row: FactValues, fact: FactValues) {
  return (
    row.sourceId === fact.sourceId &&
    row.text === fact.text &&
    row.isStatic === fact.isStatic &&
    row.isLatest === fact.isLatest &&
    row.isForgotten === fact.isForgotten &&
    row.version === fact.version &&
    row.createdAt.getTime() === fact.createdAt.getTime() &&
    row.updatedAt.getTime() === fact.updatedAt.getTime()
  );
}

interface SourceValues {
  readonly kind: string;
  readonly title: string;
  readonly summary: string | null;
  readonly status: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface FactValues {
  readonly sourceId: string | null;
  readonly text: string;
  readonly isStatic: boolean;
  readonly isLatest: boolean;
  readonly isForgotten: boolean;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const sourceValues = (source: MemorySourceRow): SourceValues => ({
  // The store has no kind for older sources; the graph draws them as plain sources.
  kind: source.kind ?? "source",
  title: source.title,
  summary: source.summary,
  status: source.status,
  createdAt: time(source.createdAt),
  updatedAt: time(source.updatedAt),
});

const factValues = (fact: MemoryFactRow): FactValues => ({
  sourceId: fact.sourceId,
  text: fact.text,
  isStatic: fact.isStatic,
  isLatest: fact.isLatest,
  isForgotten: fact.isForgotten,
  version: fact.version,
  createdAt: time(fact.createdAt),
  updatedAt: time(fact.updatedAt),
});

interface SavedSource extends SourceValues {
  readonly id: string;
}

interface SavedFact extends FactValues {
  readonly id: string;
}

/** What `replace` writes to make one memory's copy equal `rows`, from the rows it holds now. */
export interface ReplacePlan {
  readonly goneSources: readonly string[];
  readonly goneFacts: readonly string[];
  /** Pending notes the store did not list, kept (`keepsPending`). */
  readonly pending: number;
  /** New and changed sources, each id once. */
  readonly sources: readonly (SourceValues & { readonly id: string })[];
  /**
   * New and changed facts, each id once. A new id another memory holds is in here too: the
   * upsert leaves it where it is.
   */
  readonly facts: readonly (FactValues & { readonly id: string })[];
}

/** The last row for each id: one statement can't write a row twice. */
const lastById = <T extends { readonly id: string }>(rows: readonly T[]) => [
  ...new Map(rows.map((row) => [row.id, row])).values(),
];

export function planReplace(
  saved: { readonly sources: readonly SavedSource[]; readonly facts: readonly SavedFact[] },
  rows: MemoryRows,
  now: Date,
): ReplacePlan {
  const keepSources = new Set(rows.sources.map((source) => source.id));
  const keepFacts = new Set(rows.facts.map((fact) => fact.id));
  const missing = saved.sources.filter((row) => !keepSources.has(row.id));
  const sourceById = new Map(saved.sources.map((row) => [row.id, row]));
  const factById = new Map(saved.facts.map((row) => [row.id, row]));

  return {
    goneSources: missing.filter((row) => !keepsPending(row, now)).map((row) => row.id),
    goneFacts: saved.facts.map((row) => row.id).filter((id) => !keepFacts.has(id)),
    pending: missing.filter((row) => keepsPending(row, now)).length,
    sources: lastById(rows.sources).flatMap((source) => {
      const values = sourceValues(source);
      const row = sourceById.get(source.id);

      return row && sameSource(row, values) ? [] : [{ id: source.id, ...values }];
    }),
    facts: lastById(rows.facts).flatMap((fact) => {
      const values = factValues(fact);
      const row = factById.get(fact.id);

      return row && sameFact(row, values) ? [] : [{ id: fact.id, ...values }];
    }),
  };
}

/** One JSON array of rows, read back with `json_to_recordset`: one parameter for any number. */
const ownerJson = (owner: CopyOwner) => ({
  workspace_id: owner.workspaceId,
  company_id: owner.companyId,
  contact_id: owner.contactId,
  deal_id: owner.dealId,
});

export const sourcesJson = (owner: CopyOwner, sources: ReplacePlan["sources"]) =>
  JSON.stringify(
    sources.map((source) => ({
      id: source.id,
      ...ownerJson(owner),
      kind: source.kind,
      title: source.title,
      summary: source.summary,
      status: source.status,
      created_at: source.createdAt.toISOString(),
      updated_at: source.updatedAt.toISOString(),
    })),
  );

export const factsJson = (owner: CopyOwner, facts: ReplacePlan["facts"]) =>
  JSON.stringify(
    facts.map((fact) => ({
      id: fact.id,
      ...ownerJson(owner),
      source_id: fact.sourceId,
      text: fact.text,
      is_static: fact.isStatic,
      is_latest: fact.isLatest,
      is_forgotten: fact.isForgotten,
      version: fact.version,
      created_at: fact.createdAt.toISOString(),
      updated_at: fact.updatedAt.toISOString(),
    })),
  );

export function prismaMemoryMirror(db: Db, pool: Pool): MemoryMirror {
  return {
    replace: (owner, rows, now) =>
      db.transaction(async (tx) => {
        const sources = tx.orm.public.MemorySource;
        const facts = tx.orm.public.MemoryFact;
        const { workspaceId, companyId, contactId, dealId } = owner;
        const syncedAt = now.toISOString();

        // Chained clauses AND together: one memory's rows, by all three record columns.
        const ownSources = sources
          .where({ workspaceId })
          .where((row) =>
            companyId === null ? row.companyId.isNull() : row.companyId.eq(companyId),
          )
          .where((row) =>
            contactId === null ? row.contactId.isNull() : row.contactId.eq(contactId),
          )
          .where((row) => (dealId === null ? row.dealId.isNull() : row.dealId.eq(dealId)));

        const ownFacts = facts
          .where({ workspaceId })
          .where((row) =>
            companyId === null ? row.companyId.isNull() : row.companyId.eq(companyId),
          )
          .where((row) =>
            contactId === null ? row.contactId.isNull() : row.contactId.eq(contactId),
          )
          .where((row) => (dealId === null ? row.dealId.isNull() : row.dealId.eq(dealId)));

        const saved = { sources: await ownSources.all(), facts: await ownFacts.all() };
        const plan = planReplace(saved, rows, now);
        const { goneFacts, goneSources } = plan;

        // Raw deletes: the ORM's deleteAll reads the rows first inside a savepoint (four statements).
        if (goneFacts.length > 0) {
          await tx.execute(
            tx.raw.sql`DELETE FROM memory_fact WHERE workspace_id = ${workspaceId}
              AND id IN (SELECT json_array_elements_text(${JSON.stringify(goneFacts)}::json))`
              .affectedCount()
              .build(),
          );
        }

        if (goneSources.length > 0) {
          await tx.execute(
            tx.raw.sql`DELETE FROM memory_source WHERE workspace_id = ${workspaceId}
              AND id IN (SELECT json_array_elements_text(${JSON.stringify(goneSources)}::json))`
              .affectedCount()
              .build(),
          );
        }

        // Sources first: facts point at them. One statement per table, whatever the row count;
        // the WHERE leaves rows that did not change untouched, so Electric sends nothing for them.
        if (plan.sources.length > 0) {
          await tx.execute(
            tx.raw.sql`
            INSERT INTO memory_source AS s (id, workspace_id, company_id, contact_id, deal_id,
              kind, title, summary, status, created_at, updated_at, synced_at)
            SELECT r.id, r.workspace_id, r.company_id, r.contact_id, r.deal_id,
              r.kind, r.title, r.summary, r.status, r.created_at, r.updated_at,
              ${syncedAt}::timestamptz
              FROM json_to_recordset(${sourcesJson(owner, plan.sources)}::json) AS r(
                id text, workspace_id text, company_id text, contact_id text, deal_id text,
                kind text, title text, summary text, status text,
                created_at timestamptz, updated_at timestamptz)
            ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, title = excluded.title,
              summary = excluded.summary, status = excluded.status,
              created_at = excluded.created_at, updated_at = excluded.updated_at,
              synced_at = excluded.synced_at
            WHERE (s.kind, s.title, s.summary, s.status, s.created_at, s.updated_at)
              IS DISTINCT FROM (excluded.kind, excluded.title, excluded.summary, excluded.status,
                excluded.created_at, excluded.updated_at)`
              .affectedCount()
              .build(),
          );
        }

        // A fact id another memory already holds stays there (the owner check): an upsert would
        // move it, even across workspaces.
        if (plan.facts.length > 0) {
          await tx.execute(
            tx.raw.sql`
            INSERT INTO memory_fact AS f (id, workspace_id, company_id, contact_id, deal_id,
              source_id, text, is_static, is_latest, is_forgotten, version,
              created_at, updated_at, synced_at)
            SELECT r.id, r.workspace_id, r.company_id, r.contact_id, r.deal_id,
              r.source_id, r.text, r.is_static, r.is_latest, r.is_forgotten, r.version,
              r.created_at, r.updated_at, ${syncedAt}::timestamptz
              FROM json_to_recordset(${factsJson(owner, plan.facts)}::json) AS r(
                id text, workspace_id text, company_id text, contact_id text, deal_id text,
                source_id text, text text, is_static boolean, is_latest boolean,
                is_forgotten boolean, version int4, created_at timestamptz, updated_at timestamptz)
            ON CONFLICT (id) DO UPDATE SET source_id = excluded.source_id, text = excluded.text,
              is_static = excluded.is_static, is_latest = excluded.is_latest,
              is_forgotten = excluded.is_forgotten, version = excluded.version,
              created_at = excluded.created_at, updated_at = excluded.updated_at,
              synced_at = excluded.synced_at
            WHERE (f.workspace_id, f.company_id, f.contact_id, f.deal_id)
                IS NOT DISTINCT FROM (excluded.workspace_id, excluded.company_id,
                  excluded.contact_id, excluded.deal_id)
              AND (f.source_id, f.text, f.is_static, f.is_latest, f.is_forgotten, f.version,
                f.created_at, f.updated_at)
                IS DISTINCT FROM (excluded.source_id, excluded.text, excluded.is_static,
                  excluded.is_latest, excluded.is_forgotten, excluded.version,
                  excluded.created_at, excluded.updated_at)`
              .affectedCount()
              .build(),
          );
        }

        return plan.pending;
      }),
    addPending: async (owner, source, now) => {
      const { result: added, txid } = await transactWithTxid(db, async (tx) => {
        const sources = tx.orm.public.MemorySource;

        // Ids carry their owner's record id, so a taken id is this memory's (or a forged one).
        if (await sources.where({ id: source.id }).first()) return false;

        await sources.create({ id: source.id, ...owner, ...sourceValues(source), syncedAt: now });

        return true;
      });

      return added ? txid : null;
    },
    forget: async (owner, factIds) => {
      if (factIds.length === 0) return;

      const { workspaceId, companyId, contactId, dealId } = owner;

      // Only the named memory's rows: a fact id from another memory changes nothing.
      await db.orm.public.MemoryFact.where({ workspaceId })
        .where((row) => (companyId === null ? row.companyId.isNull() : row.companyId.eq(companyId)))
        .where((row) => (contactId === null ? row.contactId.isNull() : row.contactId.eq(contactId)))
        .where((row) => (dealId === null ? row.dealId.isNull() : row.dealId.eq(dealId)))
        .where((row) => row.id.in([...factIds]))
        .updateAll({ isForgotten: true });
    },
    removeSource: async (workspaceId, sourceId) => {
      await db.orm.public.MemorySource.where({ workspaceId, id: sourceId }).deleteAll();
    },
    unsettled: async (workspaceId) => {
      const processing = await db.orm.public.MemorySource.where({
        workspaceId,
        status: "processing",
      }).all();

      const owners = new Map(
        processing.map((row) => {
          const owner: CopyOwner = {
            workspaceId,
            companyId: row.companyId,
            contactId: row.contactId,
            dealId: row.dealId,
          };

          return [[owner.companyId, owner.contactId, owner.dealId].join("|"), owner];
        }),
      );

      return [...owners.values()];
    },
    uncopied: async () => {
      const result = await pool.query<{
        workspace_id: string;
        company_id: string | null;
        contact_id: string | null;
        deal_id: string | null;
      }>(
        `SELECT w.id AS workspace_id, NULL AS company_id, NULL AS contact_id, NULL AS deal_id
           FROM workspace w
          WHERE NOT EXISTS (SELECT 1 FROM memory_source s
                             WHERE s.workspace_id = w.id AND s.company_id IS NULL
                               AND s.contact_id IS NULL AND s.deal_id IS NULL)
         UNION ALL
         SELECT c.workspace_id, c.id, NULL, NULL FROM company c
          WHERE c.archived_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM memory_source s WHERE s.company_id = c.id)
         UNION ALL
         SELECT c.workspace_id, NULL, c.id, NULL FROM contact c
          WHERE c.archived_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM memory_source s WHERE s.contact_id = c.id)
         UNION ALL
         SELECT d.workspace_id, NULL, NULL, d.id FROM deal d
          WHERE d.archived_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM memory_source s WHERE s.deal_id = d.id)`,
      );

      return result.rows.map((row) => ({
        workspaceId: row.workspace_id,
        companyId: row.company_id,
        contactId: row.contact_id,
        dealId: row.deal_id,
      }));
    },
  };
}
