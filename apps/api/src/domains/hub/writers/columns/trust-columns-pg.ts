import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { BOOL, iso, json, JSONB, TEXT, TIME } from "./values.ts";

/** Trust claims and the published site's `stale_at` (`TrustWriter`). */

/**
 * Each framework and control its live requirements link by a live link (ADR 0067), with the
 * framework's status and the state.
 */
export const readClaimTargets = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.readClaimTargets", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT DISTINCT f.id AS framework_id, f.status AS framework_status,
          c.id AS control_id, c.state AS control_state
         FROM requirement_control rc
         JOIN requirement r ON r.id = rc.requirement_id
         JOIN framework f ON f.id = r.framework_id
         JOIN control c ON c.id = rc.control_id
        WHERE rc.workspace_id = ${workspaceId} AND rc.removed_at IS NULL AND r.removed_at IS NULL
        ORDER BY f.id, c.id`
        .returnsRow({
          framework_id: TEXT,
          framework_status: TEXT,
          control_id: TEXT,
          control_state: TEXT,
        })
        .build(),
    );

    return [...rows].map((row) => ({
      frameworkId: row.framework_id,
      frameworkStatus: row.framework_status,
      controlId: row.control_id,
      controlState: row.control_state,
    }));
  });

/** Locks a workspace's trust claims in id order (spec 8.3). Take the trust lock first. */
export const lockTrustClaims = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.lockTrustClaims", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, framework_id, control_id, eligible, reason FROM trust_claim
        WHERE workspace_id = ${workspaceId}
        ORDER BY id FOR UPDATE`
        .returnsRow({
          id: TEXT,
          framework_id: TEXT,
          control_id: TEXT,
          eligible: BOOL,
          reason: TEXT,
        })
        .build(),
    );

    return [...rows].map((row) => ({
      id: row.id,
      frameworkId: row.framework_id,
      controlId: row.control_id,
      eligible: row.eligible,
      reason: row.reason,
    }));
  });

/** Adds claims; a claim that exists for the framework and control stays as it is. */
export const insertTrustClaims = (
  tx: DbTx,
  workspaceId: string,
  claims: readonly {
    readonly id: string;
    readonly frameworkId: string;
    readonly controlId: string;
    readonly reason: string;
  }[],
  at: Date,
): Effect.Effect<void, StoreError> => {
  if (claims.length === 0) return Effect.void;

  const records = json(
    claims.map((claim) => ({
      id: claim.id,
      framework_id: claim.frameworkId,
      control_id: claim.controlId,
      reason: claim.reason,
    })),
  );

  return storeCall("hub.insertTrustClaims", () =>
    tx.execute(
      tx.raw.sql`INSERT INTO trust_claim (id, workspace_id, framework_id, control_id, eligible,
          reason, updated_at)
        SELECT r.id, ${workspaceId}, r.framework_id, r.control_id, (r.reason = 'passing'), r.reason,
               ${at.toISOString()}::timestamptz
          FROM jsonb_to_recordset(${records}::jsonb) AS r(id text, framework_id text,
               control_id text, reason text)
        ON CONFLICT (framework_id, control_id) DO NOTHING`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

/** Sets the reason of locked claims; eligibility follows it, and `updated_at` is the change's. */
export const updateTrustClaims = (
  tx: DbTx,
  claims: readonly { readonly id: string; readonly reason: string }[],
  at: Date,
): Effect.Effect<void, StoreError> => {
  if (claims.length === 0) return Effect.void;

  const records = json(claims.map((claim) => ({ id: claim.id, reason: claim.reason })));

  return storeCall("hub.updateTrustClaims", () =>
    tx.execute(
      tx.raw.sql`UPDATE trust_claim t SET reason = r.reason, eligible = (r.reason = 'passing'),
          updated_at = ${at.toISOString()}::timestamptz
         FROM jsonb_to_recordset(${records}::jsonb) AS r(id text, reason text)
        WHERE t.id = r.id`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

/** Removes claims whose framework no longer links the control. */
export const deleteTrustClaims = (
  tx: DbTx,
  ids: readonly string[],
): Effect.Effect<void, StoreError> =>
  ids.length === 0
    ? Effect.void
    : storeCall("hub.deleteTrustClaims", () =>
        tx.execute(
          tx.raw.sql`DELETE FROM trust_claim
            WHERE id IN (SELECT jsonb_array_elements_text(${json(ids)}::jsonb))`
            .affectedCount()
            .build(),
        ),
      ).pipe(Effect.asVoid);

/** Locks a workspace's trust center and reads what the site shows; null before a first publish. */
export const lockTrustCenter = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.lockTrustCenter", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT status, content, stale_at FROM trust_center
        WHERE workspace_id = ${workspaceId}
        FOR UPDATE`
        .returnsRow({ status: TEXT, content: JSONB, stale_at: TIME })
        .build(),
    );

    const row = [...rows][0];

    return row ? { status: row.status, content: row.content, staleAt: row.stale_at } : null;
  });

/** The site's `stale_at`: the first change since its publish, or null while it is current. */
export const setTrustCenterStale = (tx: DbTx, workspaceId: string, staleAt: Date | null) => {
  const record = json({ stale_at: iso(staleAt) });

  return storeCall("hub.setTrustCenterStale", () =>
    tx.execute(
      tx.raw.sql`UPDATE trust_center t SET stale_at = r.stale_at, updated_at = now()
         FROM jsonb_to_record(${record}::jsonb) AS r(stale_at timestamptz)
        WHERE t.workspace_id = ${workspaceId} AND t.stale_at IS DISTINCT FROM r.stale_at`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};
