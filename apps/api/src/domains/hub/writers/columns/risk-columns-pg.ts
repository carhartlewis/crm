import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { json, TEXT } from "./values.ts";

/** Hub risks and their control links (`RiskWriter`). */

/** Adds the risk of a hub source; null when it exists already. */
export const insertHubRisk = (
  tx: DbTx,
  row: {
    readonly id: string;
    readonly workspaceId: string;
    readonly sourceKind: string;
    readonly sourceId: string;
    readonly title: string;
    readonly description: string | null;
    readonly scfRiskId: string | null;
    readonly category: string | null;
    readonly ownerUserId: string | null;
  },
): Effect.Effect<string | null, StoreError> => {
  // A caller's bug, not an outage: a defect.
  if (row.sourceKind === "member")
    return Effect.die(new Error("A hub risk needs a hub source kind."));

  const record = json({
    id: row.id,
    workspace_id: row.workspaceId,
    source_kind: row.sourceKind,
    source_id: row.sourceId,
    title: row.title,
    description: row.description,
    scf_risk_id: row.scfRiskId,
    category: row.category,
    owner_user_id: row.ownerUserId,
  });

  return storeCall("hub.insertHubRisk", async () => {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO risk (id, workspace_id, title, description, scf_risk_id, category,
          source_kind, source_id, owner_user_id, treatment, status, created_at, updated_at)
        SELECT r.id, r.workspace_id, r.title, r.description, r.scf_risk_id, r.category,
               r.source_kind, r.source_id, r.owner_user_id, 'undecided', 'open', now(), now()
          FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text,
               source_kind text, source_id text, title text, description text, scf_risk_id text,
               category text, owner_user_id text)
        ON CONFLICT (workspace_id, source_kind, source_id) WHERE source_kind <> 'member'
        DO NOTHING
        RETURNING id`
        .returnsRow({ id: TEXT })
        .build(),
    );

    return [...rows][0]?.id ?? null;
  });
};

/** Locks the risk of a hub source. */
export const lockHubRisk = (tx: DbTx, workspaceId: string, sourceKind: string, sourceId: string) =>
  storeCall("hub.lockHubRisk", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, status FROM risk
        WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind}
          AND source_id = ${sourceId} AND source_kind <> 'member'
        ORDER BY id FOR UPDATE`
        .returnsRow({ id: TEXT, status: TEXT })
        .build(),
    );

    return [...rows][0] ?? null;
  });

/** Opens a closed hub risk again; false when it was open. */
export const reopenHubRisk = (tx: DbTx, id: string) =>
  storeCall("hub.reopenHubRisk", async () => {
    const rows = await tx.query(
      tx.raw.sql`UPDATE risk SET status = 'open', archived_at = NULL, updated_at = now()
        WHERE id = ${id} AND source_kind <> 'member' AND status <> 'open'
        RETURNING id`
        .returnsRow({ id: TEXT })
        .build(),
    );

    return [...rows].length > 0;
  });

/** Links a hub risk to controls (`risk_control.source = 'hub'`); returns the new links. */
export const linkHubRiskControls = (
  tx: DbTx,
  workspaceId: string,
  riskId: string,
  controlIds: readonly string[],
): Effect.Effect<number, StoreError> =>
  controlIds.length === 0
    ? Effect.succeed(0)
    : storeCall("hub.linkHubRiskControls", async () => {
        const rows = await tx.query(
          tx.raw.sql`INSERT INTO risk_control (workspace_id, risk_id, control_id, source)
            SELECT ${workspaceId}, ${riskId}, c.id, 'hub' FROM control c
             WHERE c.workspace_id = ${workspaceId}
               AND c.id IN (SELECT jsonb_array_elements_text(${json(controlIds)}::jsonb))
            ON CONFLICT (risk_id, control_id) DO NOTHING
            RETURNING control_id`
            .returnsRow({ control_id: TEXT })
            .build(),
        );

        return [...rows].length;
      });
