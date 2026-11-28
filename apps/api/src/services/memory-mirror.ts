import type { Db } from "@crm/core/db";
import type { MemoryFactRow, MemoryRows, MemorySourceRow } from "@crm/core/memory";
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

export function prismaMemoryMirror(db: Db, pool: Pool): MemoryMirror {
  return {
    replace: (owner, rows, now) =>
      db.transaction(async (tx) => {
        const sources = tx.orm.public.MemorySource;
        const facts = tx.orm.public.MemoryFact;
        const { workspaceId, companyId, contactId, dealId } = owner;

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

        const [savedSources, savedFacts] = [await ownSources.all(), await ownFacts.all()];
        const keepSources = new Set(rows.sources.map((source) => source.id));
        const keepFacts = new Set(rows.facts.map((fact) => fact.id));
        const missing = savedSources.filter((row) => !keepSources.has(row.id));
        const pending = missing.filter((row) => keepsPending(row, now));
        const goneSources = missing.filter((row) => !keepsPending(row, now)).map((row) => row.id);
        const goneFacts = savedFacts.map((row) => row.id).filter((id) => !keepFacts.has(id));

        if (goneFacts.length > 0) {
          await facts
            .where({ workspaceId })
            .where((row) => row.id.in(goneFacts))
            .deleteAll();
        }

        if (goneSources.length > 0) {
          await sources
            .where({ workspaceId })
            .where((row) => row.id.in(goneSources))
            .deleteAll();
        }

        const sourceById = new Map(savedSources.map((row) => [row.id, row]));
        const factById = new Map(savedFacts.map((row) => [row.id, row]));

        // Sources first: facts point at them. One statement at a time on the transaction.
        for (const source of rows.sources) {
          const values = sourceValues(source);
          const saved = sourceById.get(source.id);

          if (saved && sameSource(saved, values)) continue;

          // oxlint-disable-next-line no-await-in-loop -- one connection: statements run in turn.
          await sources.upsert({
            create: { id: source.id, ...owner, ...values, syncedAt: now },
            update: { ...values, syncedAt: now },
          });
        }

        // A fact id another memory already holds stays there: an upsert would move it, even
        // across workspaces.
        const unseen = rows.facts.map((fact) => fact.id).filter((id) => !factById.has(id));

        const elsewhere = new Set(
          unseen.length > 0
            ? (await facts.where((row) => row.id.in(unseen)).all()).map((row) => row.id)
            : [],
        );

        for (const fact of rows.facts) {
          if (elsewhere.has(fact.id)) continue;

          const values = factValues(fact);
          const saved = factById.get(fact.id);

          if (saved && sameFact(saved, values)) continue;

          // oxlint-disable-next-line no-await-in-loop -- as above.
          await facts.upsert({
            create: { id: fact.id, ...owner, ...values, syncedAt: now },
            update: { ...values, syncedAt: now },
          });
        }

        return pending.length;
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
