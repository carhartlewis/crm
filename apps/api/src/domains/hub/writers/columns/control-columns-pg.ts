import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { BOOL, INT, iso, json, TEXT, TIME } from "./values.ts";

/** The derived control and evidence columns (`ControlStateWriter`, spec 7.0). */

export interface LockedControl {
  readonly id: string;
  readonly scfId: string;
  readonly status: string;
  readonly cadence: string | null;
  readonly weight: number;
  readonly ownerUserId: string | null;
  readonly inScope: boolean;
  readonly state: string;
  readonly evidenceStatus: string;
  readonly evidenceDueAt: Date | null;
  readonly openSignals: number;
  readonly blockingSignals: number;
  readonly acceptedUntil: Date | null;
  readonly stateChangedAt: Date | null;
}

/** Locks a workspace's controls in id order and reads them (spec 8.3). */
export const lockControls = (
  tx: DbTx,
  workspaceId: string,
  ids: readonly string[],
): Effect.Effect<LockedControl[], StoreError> =>
  ids.length === 0
    ? Effect.succeed([])
    : storeCall("hub.lockControls", async () => {
        const rows = await tx.query(
          tx.raw.sql`SELECT id, scf_id, status, cadence, weight, owner_user_id, in_scope, state,
              evidence_status, evidence_due_at, open_signals, blocking_signals, accepted_until,
              state_changed_at
             FROM control
            WHERE workspace_id = ${workspaceId}
              AND id IN (SELECT jsonb_array_elements_text(${json(ids)}::jsonb))
            ORDER BY id FOR UPDATE`
            .returnsRow({
              id: TEXT,
              scf_id: TEXT,
              status: TEXT,
              cadence: TEXT,
              weight: INT,
              owner_user_id: TEXT,
              in_scope: BOOL,
              state: TEXT,
              evidence_status: TEXT,
              evidence_due_at: TIME,
              open_signals: INT,
              blocking_signals: INT,
              accepted_until: TIME,
              state_changed_at: TIME,
            })
            .build(),
        );

        return [...rows].map((row) => ({
          id: row.id,
          scfId: row.scf_id,
          status: row.status,
          cadence: row.cadence,
          weight: row.weight,
          ownerUserId: row.owner_user_id,
          inScope: row.in_scope,
          state: row.state,
          evidenceStatus: row.evidence_status,
          evidenceDueAt: row.evidence_due_at,
          openSignals: row.open_signals,
          blockingSignals: row.blocking_signals,
          acceptedUntil: row.accepted_until,
          stateChangedAt: row.state_changed_at,
        }));
      });

export interface ControlColumns {
  readonly inScope: boolean;
  readonly state: string;
  readonly evidenceStatus: string;
  readonly evidenceDueAt: Date | null;
  readonly openSignals: number;
  readonly blockingSignals: number;
  readonly acceptedUntil: Date | null;
  readonly stateChangedAt: Date | null;
}

/** Writes a locked control's hub columns. */
export const writeControlColumns = (tx: DbTx, id: string, columns: ControlColumns) => {
  const record = json({
    in_scope: columns.inScope,
    state: columns.state,
    evidence_status: columns.evidenceStatus,
    evidence_due_at: iso(columns.evidenceDueAt),
    open_signals: columns.openSignals,
    blocking_signals: columns.blockingSignals,
    accepted_until: iso(columns.acceptedUntil),
    state_changed_at: iso(columns.stateChangedAt),
  });

  return storeCall("hub.writeControlColumns", () =>
    tx.execute(
      tx.raw.sql`UPDATE control c SET in_scope = r.in_scope, state = r.state,
          evidence_status = r.evidence_status, evidence_due_at = r.evidence_due_at,
          open_signals = r.open_signals, blocking_signals = r.blocking_signals,
          accepted_until = r.accepted_until, state_changed_at = r.state_changed_at,
          updated_at = now()
         FROM jsonb_to_record(${record}::jsonb) AS r(in_scope boolean, state text,
          evidence_status text, evidence_due_at timestamptz, open_signals int,
          blocking_signals int, accepted_until timestamptz, state_changed_at timestamptz)
        WHERE c.id = ${id}`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

export interface LockedEvidence {
  readonly id: string;
  readonly frequency: string;
  readonly applicable: boolean;
  readonly status: string;
  readonly validUntil: Date | null;
}

/** Locks evidence items in id order, after their controls (spec 8.3). */
export const lockEvidence = (
  tx: DbTx,
  workspaceId: string,
  ids: readonly string[],
): Effect.Effect<LockedEvidence[], StoreError> =>
  ids.length === 0
    ? Effect.succeed([])
    : storeCall("hub.lockEvidence", async () => {
        const rows = await tx.query(
          tx.raw.sql`SELECT id, frequency, not_applicable_reason IS NULL AS applicable, status,
              valid_until
             FROM evidence
            WHERE workspace_id = ${workspaceId}
              AND id IN (SELECT jsonb_array_elements_text(${json(ids)}::jsonb))
            ORDER BY id FOR UPDATE`
            .returnsRow({
              id: TEXT,
              frequency: TEXT,
              applicable: BOOL,
              status: TEXT,
              valid_until: TIME,
            })
            .build(),
        );

        return [...rows].map((row) => ({
          id: row.id,
          frequency: row.frequency,
          applicable: row.applicable,
          status: row.status,
          validUntil: row.valid_until,
        }));
      });

/** Writes a locked evidence item's `status` and `valid_until` (spec 7.0). */
export const writeEvidenceColumns = (
  tx: DbTx,
  id: string,
  columns: { readonly status: string; readonly validUntil: Date | null },
) => {
  const record = json({ status: columns.status, valid_until: iso(columns.validUntil) });

  return storeCall("hub.writeEvidenceColumns", () =>
    tx.execute(
      tx.raw.sql`UPDATE evidence e SET status = r.status, valid_until = r.valid_until,
          updated_at = now()
         FROM jsonb_to_record(${record}::jsonb) AS r(status text, valid_until timestamptz)
        WHERE e.id = ${id}`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};
