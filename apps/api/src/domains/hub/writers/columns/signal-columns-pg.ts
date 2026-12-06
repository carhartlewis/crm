import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { FLOAT, iso, json, JSONB, TEXT, TIME } from "./values.ts";

/** Signals (`SignalWriter`) and signal proofs (`EvidenceWriter`). */

export interface SignalRow {
  readonly id: string;
  readonly scfControlId: string;
  readonly linkedBy: string;
  readonly linkConfidence: number | null;
  readonly outcome: string;
  readonly severity: string | null;
  readonly fixBy: Date | null;
  readonly riskAcceptanceId: string | null;
  readonly proofSummary: string | null;
  readonly proofDetails: unknown;
  readonly sourceVersion: string;
}

/** Locks one source's signals in id order. Take the source's advisory lock first. */
export const lockSourceSignals = (
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
): Effect.Effect<SignalRow[], StoreError> =>
  storeCall("hub.lockSourceSignals", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, scf_control_id, linked_by, link_confidence, outcome, severity, fix_by,
          risk_acceptance_id, proof_summary, proof_details, source_version
         FROM control_signal
        WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind}
          AND source_id = ${sourceId}
        ORDER BY id FOR UPDATE`
        .returnsRow({
          id: TEXT,
          scf_control_id: TEXT,
          linked_by: TEXT,
          link_confidence: FLOAT,
          outcome: TEXT,
          severity: TEXT,
          fix_by: TIME,
          risk_acceptance_id: TEXT,
          proof_summary: TEXT,
          proof_details: JSONB,
          source_version: TEXT,
        })
        .build(),
    );

    return [...rows].map((row) => ({
      id: row.id,
      scfControlId: row.scf_control_id,
      linkedBy: row.linked_by,
      linkConfidence: row.link_confidence,
      outcome: row.outcome,
      severity: row.severity,
      fixBy: row.fix_by,
      riskAcceptanceId: row.risk_acceptance_id,
      proofSummary: row.proof_summary,
      proofDetails: row.proof_details,
      sourceVersion: row.source_version,
    }));
  });

/** The source ids of a kind that still have signals that are not void. */
export const liveSignalSources = (tx: DbTx, workspaceId: string, sourceKind: string) =>
  storeCall("hub.liveSignalSources", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT DISTINCT source_id FROM control_signal
        WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind} AND outcome <> 'void'`
        .returnsRow({ source_id: TEXT })
        .build(),
    );

    return [...rows].map((row) => row.source_id);
  });

export interface SignalValues {
  readonly linkedBy: string;
  readonly linkConfidence: number | null;
  readonly outcome: string;
  readonly severity: string | null;
  readonly fixBy: Date | null;
  readonly riskAcceptanceId: string | null;
  readonly proofSummary: string | null;
  readonly proofDetails: unknown;
  readonly sourceVersion: string;
}

const signalRecord = (values: SignalValues) => ({
  linked_by: values.linkedBy,
  link_confidence: values.linkConfidence,
  outcome: values.outcome,
  severity: values.severity,
  fix_by: iso(values.fixBy),
  risk_acceptance_id: values.riskAcceptanceId,
  proof_summary: values.proofSummary,
  proof_details: values.proofDetails ?? null,
  source_version: values.sourceVersion,
});

export const insertSignal = (
  tx: DbTx,
  row: SignalValues & {
    readonly id: string;
    readonly workspaceId: string;
    readonly scfControlId: string;
    readonly sourceKind: string;
    readonly sourceId: string;
    readonly observedAt: Date;
  },
) => {
  const record = json({
    ...signalRecord(row),
    id: row.id,
    workspace_id: row.workspaceId,
    scf_control_id: row.scfControlId,
    source_kind: row.sourceKind,
    source_id: row.sourceId,
    observed_at: iso(row.observedAt),
  });

  return storeCall("hub.insertSignal", () =>
    tx.execute(
      tx.raw.sql`INSERT INTO control_signal (id, workspace_id, scf_control_id, source_kind,
          source_id, linked_by, link_confidence, outcome, severity, fix_by, risk_acceptance_id,
          proof_summary, proof_details, source_version, observed_at, updated_at)
        SELECT r.id, r.workspace_id, r.scf_control_id, r.source_kind, r.source_id, r.linked_by,
               r.link_confidence, r.outcome, r.severity, r.fix_by, r.risk_acceptance_id,
               r.proof_summary, r.proof_details, r.source_version, r.observed_at, now()
          FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text,
               scf_control_id text, source_kind text, source_id text, linked_by text,
               link_confidence real, outcome text, severity text, fix_by timestamptz,
               risk_acceptance_id text, proof_summary text, proof_details jsonb,
               source_version text, observed_at timestamptz)
        ON CONFLICT (workspace_id, source_kind, source_id, scf_control_id) DO NOTHING`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

/** Rewrites a locked signal. `observedAt` moves when its outcome or proof changed. */
export const updateSignal = (
  tx: DbTx,
  id: string,
  values: SignalValues,
  observedAt: Date | null,
) => {
  const record = json({ ...signalRecord(values), observed_at: iso(observedAt) });

  return storeCall("hub.updateSignal", () =>
    tx.execute(
      tx.raw.sql`UPDATE control_signal s SET linked_by = r.linked_by,
          link_confidence = r.link_confidence, outcome = r.outcome, severity = r.severity,
          fix_by = r.fix_by, risk_acceptance_id = r.risk_acceptance_id,
          proof_summary = r.proof_summary, proof_details = r.proof_details,
          source_version = r.source_version,
          observed_at = coalesce(r.observed_at, s.observed_at), updated_at = now()
         FROM jsonb_to_record(${record}::jsonb) AS r(linked_by text, link_confidence real,
          outcome text, severity text, fix_by timestamptz, risk_acceptance_id text,
          proof_summary text, proof_details jsonb, source_version text, observed_at timestamptz)
        WHERE s.id = ${id}`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

// ─── Signal proofs (EvidenceWriter) ──────────────────────────────────────────────────────────

/** The origin key prefix of one signal's proofs: `signal:<signalId>:`. */
export const signalOriginPrefix = (signalId: string) => `signal:${signalId}:`;

/** Inserts a signal proof; null when the item has it already. */
export const insertSignalProof = (
  tx: DbTx,
  row: {
    readonly id: string;
    readonly workspaceId: string;
    readonly evidenceId: string;
    readonly originKey: string;
    readonly sourceKind: string;
    readonly sourceId: string;
    readonly summary: string;
    readonly details: unknown;
    readonly collectedAt: Date;
    readonly validUntil: Date | null;
  },
) => {
  const record = json({
    id: row.id,
    workspace_id: row.workspaceId,
    evidence_id: row.evidenceId,
    origin_key: row.originKey,
    source_kind: row.sourceKind,
    source_id: row.sourceId,
    summary: row.summary,
    details: row.details ?? null,
    collected_at: iso(row.collectedAt),
    valid_until: iso(row.validUntil),
  });

  return storeCall("hub.insertSignalProof", async () => {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO evidence_proof (id, workspace_id, evidence_id, origin_kind,
          origin_key, source_kind, source_id, summary, details, collected_at, valid_until)
        SELECT r.id, r.workspace_id, r.evidence_id, 'signal', r.origin_key, r.source_kind,
               r.source_id, r.summary, r.details, r.collected_at, r.valid_until
          FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text,
               evidence_id text, origin_key text, source_kind text, source_id text, summary text,
               details jsonb, collected_at timestamptz, valid_until timestamptz)
        ON CONFLICT (evidence_id, origin_key) DO NOTHING
        RETURNING id`
        .returnsRow({ id: TEXT })
        .build(),
    );

    return [...rows][0]?.id ?? null;
  });
};

/**
 * Revokes a signal's live proofs, except the proof `keep` on the items `keepItems` (the current
 * source version's). Returns what it revoked.
 */
export const revokeSignalProofs = (
  tx: DbTx,
  input: {
    readonly workspaceId: string;
    readonly signalId: string;
    readonly keep: string | null;
    readonly keepItems: readonly string[];
    readonly reason: string;
    readonly at: Date;
  },
) =>
  storeCall("hub.revokeSignalProofs", async () => {
    const rows = await tx.query(
      tx.raw.sql`UPDATE evidence_proof SET revoked_at = ${input.at.toISOString()}::timestamptz,
          revoked_reason = ${input.reason}
        WHERE workspace_id = ${input.workspaceId} AND origin_kind = 'signal'
          AND revoked_at IS NULL
          AND starts_with(origin_key, ${signalOriginPrefix(input.signalId)})
          AND NOT (origin_key = ${input.keep ?? ""}
            AND evidence_id IN (SELECT jsonb_array_elements_text(${json(input.keepItems)}::jsonb)))
        RETURNING id, evidence_id`
        .returnsRow({ id: TEXT, evidence_id: TEXT })
        .build(),
    );

    return [...rows].map((row) => ({ id: row.id, evidenceId: row.evidence_id }));
  });
