/** The Postgres adapter of `MemoryMirror` (ADR 0037, 0062): each call is one named effect. */
import type { Db } from "@comp/core/db";
import type { Pool } from "pg";
import { storeCall } from "../../platform/failures.ts";
import { transactWithTxid } from "../../platform/txid.ts";
import {
  type CopyOwner,
  factsJson,
  type MemoryMirrorService,
  planReplace,
  sourcesJson,
  sourceValues,
} from "./memory-mirror.ts";

export function prismaMemoryMirror(db: Db, pool: Pool): MemoryMirrorService {
  return {
    replace: (owner, rows, now) =>
      storeCall("memory.mirror.replace", () =>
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
      ),
    addPending: (owner, source, now) =>
      storeCall("memory.mirror.addPending", async () => {
        const { result: added, txid } = await transactWithTxid(db, async (tx) => {
          const sources = tx.orm.public.MemorySource;

          // Ids carry their owner's record id, so a taken id is this memory's (or a forged one).
          if (await sources.where({ id: source.id }).first()) return false;

          await sources.create({ id: source.id, ...owner, ...sourceValues(source), syncedAt: now });

          return true;
        });

        return added ? txid : null;
      }),
    forget: (owner, factIds) =>
      storeCall("memory.mirror.forget", async () => {
        if (factIds.length === 0) return;

        const { workspaceId, companyId, contactId, dealId } = owner;

        // Only the named memory's rows: a fact id from another memory changes nothing.
        await db.orm.public.MemoryFact.where({ workspaceId })
          .where((row) =>
            companyId === null ? row.companyId.isNull() : row.companyId.eq(companyId),
          )
          .where((row) =>
            contactId === null ? row.contactId.isNull() : row.contactId.eq(contactId),
          )
          .where((row) => (dealId === null ? row.dealId.isNull() : row.dealId.eq(dealId)))
          .where((row) => row.id.in([...factIds]))
          .updateAll({ isForgotten: true });
      }),
    removeSource: (workspaceId, sourceId) =>
      storeCall("memory.mirror.removeSource", async () => {
        await db.orm.public.MemorySource.where({ workspaceId, id: sourceId }).deleteAll();
      }),
    unsettled: (workspaceId) =>
      storeCall("memory.mirror.unsettled", async () => {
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
      }),
    uncopied: () =>
      storeCall("memory.mirror.uncopied", async () => {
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
      }),
  };
}
