import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { FLOAT, iso, json, TEXT, TIME } from "./values.ts";

/** Source links (`LinkWriter`). */

export interface LinkRow {
  readonly scfControlId: string;
  readonly linkedBy: string;
  readonly confidence: number | null;
  readonly evidenceCode: string | null;
  readonly removedAt: Date | null;
}

/** Locks one source's control links in control order. Take the source's advisory lock first. */
export const lockSourceLinks = (
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
): Effect.Effect<LinkRow[], StoreError> =>
  storeCall("hub.lockSourceLinks", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT scf_control_id, linked_by, confidence, evidence_code, removed_at
         FROM source_control_link
        WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind}
          AND source_id = ${sourceId}
        ORDER BY scf_control_id FOR UPDATE`
        .returnsRow({
          scf_control_id: TEXT,
          linked_by: TEXT,
          confidence: FLOAT,
          evidence_code: TEXT,
          removed_at: TIME,
        })
        .build(),
    );

    return [...rows].map((row) => ({
      scfControlId: row.scf_control_id,
      linkedBy: row.linked_by,
      confidence: row.confidence,
      evidenceCode: row.evidence_code,
      removedAt: row.removed_at,
    }));
  });

/** Writes one control link of a source: a new row, or the locked row's new values. */
export const writeSourceLink = (
  tx: DbTx,
  row: LinkRow & {
    readonly workspaceId: string;
    readonly sourceKind: string;
    readonly sourceId: string;
  },
) => {
  const record = json({
    workspace_id: row.workspaceId,
    source_kind: row.sourceKind,
    source_id: row.sourceId,
    scf_control_id: row.scfControlId,
    linked_by: row.linkedBy,
    confidence: row.confidence,
    evidence_code: row.evidenceCode,
    removed_at: iso(row.removedAt),
  });

  return storeCall("hub.writeSourceLink", () =>
    tx.execute(
      tx.raw.sql`INSERT INTO source_control_link (workspace_id, source_kind, source_id,
          scf_control_id, linked_by, confidence, evidence_code, removed_at, created_at, updated_at)
        SELECT r.workspace_id, r.source_kind, r.source_id, r.scf_control_id, r.linked_by,
               r.confidence, r.evidence_code, r.removed_at, now(), now()
          FROM jsonb_to_record(${record}::jsonb) AS r(workspace_id text, source_kind text,
               source_id text, scf_control_id text, linked_by text, confidence real,
               evidence_code text, removed_at timestamptz)
        ON CONFLICT (workspace_id, source_kind, source_id, scf_control_id) DO UPDATE SET
          linked_by = EXCLUDED.linked_by, confidence = EXCLUDED.confidence,
          evidence_code = EXCLUDED.evidence_code, removed_at = EXCLUDED.removed_at,
          updated_at = now()`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

/** Drops links Jev or a rule made that no longer hold. Member links and removals stay. */
export const dropSourceLinks = (
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
  scfControlIds: readonly string[],
): Effect.Effect<void, StoreError> =>
  scfControlIds.length === 0
    ? Effect.void
    : storeCall("hub.dropSourceLinks", () =>
        tx.execute(
          tx.raw.sql`DELETE FROM source_control_link
            WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind}
              AND source_id = ${sourceId} AND linked_by <> 'member' AND removed_at IS NULL
              AND scf_control_id IN (SELECT jsonb_array_elements_text(${json(scfControlIds)}::jsonb))`
            .affectedCount()
            .build(),
        ),
      ).pipe(Effect.asVoid);
