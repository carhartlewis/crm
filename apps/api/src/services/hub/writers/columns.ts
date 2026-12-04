import type { DbTx } from "../../txid.ts";

/**
 * Every SQL statement that writes a hub column (spec 5.6), as `workflow-draft-columns.ts` is for
 * ADR 0042: derived control and evidence columns, signals, source links, signal proofs, hub
 * tasks, hub risks and their control links, trust claims and score days. The hub writers in this
 * folder are the only callers; an API service that must write these rows calls a writer as a
 * library function in its own transaction. `columns.test.ts` fails when other code writes them.
 *
 * Nullable values and times travel as one JSON parameter (`jsonb_to_record`): the raw SQL lane
 * binds text and numbers only. Statements that recompute rows lock them first, in id order.
 */

const json = <T>(value: T) => JSON.stringify(value);

const iso = (date: Date | null) => (date ? date.toISOString() : null);

const TEXT = "pg/text@1";
const TIME = "pg/timestamptz-date@1";
const INT = "pg/int4@1";
const BOOL = "pg/bool@1";
const JSONB = "pg/jsonb@1";
const FLOAT = "pg/float4@1";

// ─── Locks ───────────────────────────────────────────────────────────────────────────────────

/** Holds `key` until the transaction ends: one source's signals refresh one at a time. */
export async function advisoryLock(tx: DbTx, key: string) {
  await tx.execute(
    tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.affectedCount().build(),
  );
}

/** Holds `key` in shared mode until the transaction ends: many holders, but no `advisoryLock`. */
export async function sharedAdvisoryLock(tx: DbTx, key: string) {
  await tx.execute(
    tx.raw.sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`
      .affectedCount()
      .build(),
  );
}

// ─── Controls and evidence (ControlStateWriter) ──────────────────────────────────────────────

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
export async function lockControls(
  tx: DbTx,
  workspaceId: string,
  ids: readonly string[],
): Promise<LockedControl[]> {
  if (ids.length === 0) return [];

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
}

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
export async function writeControlColumns(tx: DbTx, id: string, columns: ControlColumns) {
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

  await tx.execute(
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
  );
}

export interface LockedEvidence {
  readonly id: string;
  readonly frequency: string;
  readonly applicable: boolean;
  readonly status: string;
  readonly validUntil: Date | null;
}

/** Locks evidence items in id order, after their controls (spec 8.3). */
export async function lockEvidence(
  tx: DbTx,
  workspaceId: string,
  ids: readonly string[],
): Promise<LockedEvidence[]> {
  if (ids.length === 0) return [];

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
}

/** Writes a locked evidence item's `status` and `valid_until` (spec 7.0). */
export async function writeEvidenceColumns(
  tx: DbTx,
  id: string,
  columns: { readonly status: string; readonly validUntil: Date | null },
) {
  const record = json({ status: columns.status, valid_until: iso(columns.validUntil) });

  await tx.execute(
    tx.raw.sql`UPDATE evidence e SET status = r.status, valid_until = r.valid_until,
        updated_at = now()
       FROM jsonb_to_record(${record}::jsonb) AS r(status text, valid_until timestamptz)
      WHERE e.id = ${id}`
      .affectedCount()
      .build(),
  );
}

// ─── Signals (SignalWriter) ──────────────────────────────────────────────────────────────────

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
export async function lockSourceSignals(
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
): Promise<SignalRow[]> {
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
}

/** The source ids of a kind that still have signals that are not void. */
export async function liveSignalSources(tx: DbTx, workspaceId: string, sourceKind: string) {
  const rows = await tx.query(
    tx.raw.sql`SELECT DISTINCT source_id FROM control_signal
      WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind} AND outcome <> 'void'`
      .returnsRow({ source_id: TEXT })
      .build(),
  );

  return [...rows].map((row) => row.source_id);
}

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

export async function insertSignal(
  tx: DbTx,
  row: SignalValues & {
    readonly id: string;
    readonly workspaceId: string;
    readonly scfControlId: string;
    readonly sourceKind: string;
    readonly sourceId: string;
    readonly observedAt: Date;
  },
) {
  const record = json({
    ...signalRecord(row),
    id: row.id,
    workspace_id: row.workspaceId,
    scf_control_id: row.scfControlId,
    source_kind: row.sourceKind,
    source_id: row.sourceId,
    observed_at: iso(row.observedAt),
  });

  await tx.execute(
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
  );
}

/** Rewrites a locked signal. `observedAt` moves when its outcome or proof changed. */
export async function updateSignal(
  tx: DbTx,
  id: string,
  values: SignalValues,
  observedAt: Date | null,
) {
  const record = json({ ...signalRecord(values), observed_at: iso(observedAt) });

  await tx.execute(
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
  );
}

// ─── Signal proofs (EvidenceWriter) ──────────────────────────────────────────────────────────

/** The origin key prefix of one signal's proofs: `signal:<signalId>:`. */
export const signalOriginPrefix = (signalId: string) => `signal:${signalId}:`;

/** Inserts a signal proof; null when the item has it already. */
export async function insertSignalProof(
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
) {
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
}

/**
 * Revokes a signal's live proofs, except the proof `keep` on the items `keepItems` (the current
 * source version's). Returns what it revoked.
 */
export async function revokeSignalProofs(
  tx: DbTx,
  input: {
    readonly workspaceId: string;
    readonly signalId: string;
    readonly keep: string | null;
    readonly keepItems: readonly string[];
    readonly reason: string;
    readonly at: Date;
  },
) {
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
}

// ─── Hub tasks (TaskWriter) ──────────────────────────────────────────────────────────────────

/** A kind task, locked (ADR 0059). */
export interface LockedKindTask {
  readonly id: string;
  readonly subjectRef: string;
  readonly status: string;
  readonly title: string;
  readonly priority: string;
  readonly dueAt: Date | null;
  readonly closesWhen: string | null;
  /** The stored `items`, unread: `itemsOfValue` decodes it. */
  readonly items: unknown;
  readonly wordsBasis: string | null;
}

const KIND_TASK_ROW = {
  id: TEXT,
  subject_ref: TEXT,
  status: TEXT,
  title: TEXT,
  priority: TEXT,
  due_at: TIME,
  closes_when: TEXT,
  items: JSONB,
  words_basis: TEXT,
} as const;

const lockedOf = (row: {
  id: string;
  subject_ref: string;
  status: string;
  title: string;
  priority: string;
  due_at: Date | null;
  closes_when: string | null;
  items: unknown;
  words_basis: string | null;
}): LockedKindTask => ({
  id: row.id,
  subjectRef: row.subject_ref,
  status: row.status,
  title: row.title,
  priority: row.priority,
  dueAt: row.due_at,
  closesWhen: row.closes_when,
  items: row.items,
  wordsBasis: row.words_basis,
});

/** Locks the task of a kind (spec 8.3); null when the kind has no task yet. */
export async function lockKindTask(
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}`,
  subjectRef: string,
): Promise<LockedKindTask | null> {
  const rows = await tx.query(
    tx.raw.sql`SELECT id, subject_ref, status, title, priority, due_at, closes_when, items,
        words_basis FROM task
      WHERE workspace_id = ${workspaceId} AND producer = ${producer}
        AND subject_ref = ${subjectRef}
      FOR UPDATE`
      .returnsRow(KIND_TASK_ROW)
      .build(),
  );

  const row = [...rows][0];

  return row ? lockedOf(row) : null;
}

/**
 * Every open kind task of a producer, unlocked: a writer locks each one with `lockKindTask`, in
 * `subject_ref` order, before it changes it.
 */
export async function openKindTasks(
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}`,
): Promise<readonly LockedKindTask[]> {
  const rows = await tx.query(
    tx.raw.sql`SELECT id, subject_ref, status, title, priority, due_at, closes_when, items,
        words_basis FROM task
      WHERE workspace_id = ${workspaceId} AND producer = ${producer}
        AND starts_with(subject_ref, 'kind:') AND status IN ('open', 'in_progress')
      ORDER BY subject_ref`
      .returnsRow(KIND_TASK_ROW)
      .build(),
  );

  return [...rows].map(lockedOf);
}

export interface KindTaskValues {
  readonly title: string;
  readonly closesWhen: string;
  readonly priority: string;
  readonly dueAt: string | null;
  readonly assigneeUserId: string | null;
  readonly items: readonly unknown[];
}

/** Opens the task of a kind with its first items; null when it exists already. */
export async function insertKindTask(
  tx: DbTx,
  row: KindTaskValues & {
    readonly id: string;
    readonly workspaceId: string;
    readonly producer: `hub:${string}`;
    readonly subjectRef: string;
  },
) {
  const record = json({
    id: row.id,
    workspace_id: row.workspaceId,
    title: row.title,
    priority: row.priority,
    assignee_user_id: row.assigneeUserId,
    due_at: row.dueAt,
    producer: row.producer,
    subject_ref: row.subjectRef,
    closes_when: row.closesWhen,
    items: row.items,
  });

  const rows = await tx.query(
    tx.raw.sql`INSERT INTO task (id, workspace_id, title, status, priority, assignee_user_id,
        due_at, producer, subject_ref, closes_when, items, created_at, updated_at)
      SELECT r.id, r.workspace_id, r.title, 'open', r.priority, r.assignee_user_id, r.due_at,
             r.producer, r.subject_ref, r.closes_when, r.items, now(), now()
        FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text, title text,
             priority text, assignee_user_id text, due_at timestamptz, producer text,
             subject_ref text, closes_when text, items jsonb)
      ON CONFLICT (workspace_id, producer, subject_ref) WHERE subject_ref IS NOT NULL DO NOTHING
      RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  return [...rows][0]?.id ?? null;
}

/**
 * Writes a locked kind task's items and what it shows from them. A closed one opens again, for
 * its first item's assignee, with the fixed words until the agent writes new ones; an open one
 * keeps the assignee a member chose and the agent's words.
 */
export async function refreshKindTask(
  tx: DbTx,
  id: string,
  values: KindTaskValues,
  reopen: boolean,
) {
  const record = json({
    title: values.title,
    closes_when: values.closesWhen,
    priority: values.priority,
    due_at: values.dueAt,
    assignee_user_id: values.assigneeUserId,
    items: values.items,
    reopen,
  });

  await tx.execute(
    tx.raw.sql`UPDATE task t SET items = r.items, priority = r.priority, due_at = r.due_at,
        title = CASE WHEN r.reopen OR t.words_basis IS NULL THEN r.title ELSE t.title END,
        closes_when = r.closes_when,
        description = CASE WHEN r.reopen THEN NULL ELSE t.description END,
        words_basis = CASE WHEN r.reopen THEN NULL ELSE t.words_basis END,
        status = CASE WHEN r.reopen THEN 'open' ELSE t.status END,
        assignee_user_id = CASE WHEN r.reopen THEN r.assignee_user_id ELSE t.assignee_user_id END,
        completed_at = CASE WHEN r.reopen THEN NULL ELSE t.completed_at END,
        completed_by_id = CASE WHEN r.reopen THEN NULL ELSE t.completed_by_id END,
        archived_at = CASE WHEN r.reopen THEN NULL ELSE t.archived_at END,
        updated_at = now()
       FROM jsonb_to_record(${record}::jsonb) AS r(title text, closes_when text, priority text,
        due_at timestamptz, assignee_user_id text, items jsonb, reopen boolean)
      WHERE t.id = ${id}`
      .affectedCount()
      .build(),
  );
}

/** Completes a locked kind task with no items left; false when it was not open. */
export async function completeKindTask(tx: DbTx, id: string, at: Date) {
  const rows = await tx.query(
    tx.raw.sql`UPDATE task SET status = 'done', items = '[]'::jsonb,
        completed_at = ${at.toISOString()}::timestamptz, completed_by_id = NULL, updated_at = now()
      WHERE id = ${id} AND status IN ('open', 'in_progress')
      RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  return [...rows].length > 0;
}

/** Writes the items of a locked kind task alone, such as after an owner change. */
export async function writeKindItems(tx: DbTx, id: string, items: readonly unknown[]) {
  await tx.execute(
    tx.raw.sql`UPDATE task SET items = ${json(items)}::jsonb, updated_at = now() WHERE id = ${id}`
      .affectedCount()
      .build(),
  );
}

/** Writes the agent's words for the items they were written for (`task-words`). */
export async function writeTaskWords(
  tx: DbTx,
  id: string,
  words: { readonly title: string; readonly description: string; readonly basis: string },
) {
  await tx.execute(
    tx.raw.sql`UPDATE task SET title = ${words.title}, description = ${words.description},
        words_basis = ${words.basis}, updated_at = now()
      WHERE id = ${id} AND status IN ('open', 'in_progress')`
      .affectedCount()
      .build(),
  );
}

/**
 * Cancels and archives the open hub tasks of a producer that are not kind tasks: the per-record
 * tasks from before ADR 0059, whose records are now items.
 */
export async function retireRecordTasks(
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}`,
  at: Date,
) {
  const rows = await tx.query(
    tx.raw.sql`UPDATE task SET status = 'canceled', archived_at = ${at.toISOString()}::timestamptz,
        completed_at = ${at.toISOString()}::timestamptz, updated_at = now()
      WHERE workspace_id = ${workspaceId} AND producer = ${producer}
        AND subject_ref IS NOT NULL AND NOT starts_with(subject_ref, 'kind:')
        AND status IN ('open', 'in_progress')
      RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  return [...rows].length;
}

// ─── Hub risks (RiskWriter) ──────────────────────────────────────────────────────────────────

/** Adds the risk of a hub source; null when it exists already. */
export async function insertHubRisk(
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
) {
  if (row.sourceKind === "member") throw new Error("A hub risk needs a hub source kind.");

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
}

/** Locks the risk of a hub source. */
export async function lockHubRisk(
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
) {
  const rows = await tx.query(
    tx.raw.sql`SELECT id, status FROM risk
      WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind}
        AND source_id = ${sourceId} AND source_kind <> 'member'
      ORDER BY id FOR UPDATE`
      .returnsRow({ id: TEXT, status: TEXT })
      .build(),
  );

  return [...rows][0] ?? null;
}

/** Opens a closed hub risk again; false when it was open. */
export async function reopenHubRisk(tx: DbTx, id: string) {
  const rows = await tx.query(
    tx.raw.sql`UPDATE risk SET status = 'open', archived_at = NULL, updated_at = now()
      WHERE id = ${id} AND source_kind <> 'member' AND status <> 'open'
      RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  return [...rows].length > 0;
}

/** Links a hub risk to controls (`risk_control.source = 'hub'`); returns the new links. */
export async function linkHubRiskControls(
  tx: DbTx,
  workspaceId: string,
  riskId: string,
  controlIds: readonly string[],
) {
  if (controlIds.length === 0) return 0;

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
}

// ─── Source links (LinkWriter) ───────────────────────────────────────────────────────────────

export interface LinkRow {
  readonly scfControlId: string;
  readonly linkedBy: string;
  readonly confidence: number | null;
  readonly evidenceCode: string | null;
  readonly removedAt: Date | null;
}

/** Locks one source's control links in control order. Take the source's advisory lock first. */
export async function lockSourceLinks(
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
): Promise<LinkRow[]> {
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
}

/** Writes one control link of a source: a new row, or the locked row's new values. */
export async function writeSourceLink(
  tx: DbTx,
  row: LinkRow & {
    readonly workspaceId: string;
    readonly sourceKind: string;
    readonly sourceId: string;
  },
) {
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

  await tx.execute(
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
  );
}

/** Drops links Jev or a rule made that no longer hold. Member links and removals stay. */
export async function dropSourceLinks(
  tx: DbTx,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
  scfControlIds: readonly string[],
) {
  if (scfControlIds.length === 0) return;

  await tx.execute(
    tx.raw.sql`DELETE FROM source_control_link
      WHERE workspace_id = ${workspaceId} AND source_kind = ${sourceKind}
        AND source_id = ${sourceId} AND linked_by <> 'member' AND removed_at IS NULL
        AND scf_control_id IN (SELECT jsonb_array_elements_text(${json(scfControlIds)}::jsonb))`
      .affectedCount()
      .build(),
  );
}

// ─── Score history (ScoreWriter) ─────────────────────────────────────────────────────────────

/** One framework's score for one UTC day; a second write that day replaces it. */
export async function upsertScoreDay(
  tx: DbTx,
  row: {
    readonly workspaceId: string;
    readonly frameworkId: string;
    readonly day: string;
    readonly percent: number | null;
    readonly met: number;
    readonly scored: number;
  },
) {
  const record = json({
    workspace_id: row.workspaceId,
    framework_id: row.frameworkId,
    day: row.day,
    percent: row.percent,
    met: row.met,
    scored: row.scored,
  });

  await tx.execute(
    tx.raw.sql`INSERT INTO framework_score_day (workspace_id, framework_id, day, percent, met,
        scored)
      SELECT r.workspace_id, r.framework_id, r.day, r.percent, r.met, r.scored
        FROM jsonb_to_record(${record}::jsonb) AS r(workspace_id text, framework_id text,
             day date, percent int2, met int, scored int)
      ON CONFLICT (framework_id, day) DO UPDATE SET percent = EXCLUDED.percent,
        met = EXCLUDED.met, scored = EXCLUDED.scored`
      .affectedCount()
      .build(),
  );
}

// ─── Policy drift (the `policy-drift` listener) ──────────────────────────────────────────────

/**
 * A policy fact's drift after its event (spec 9.4): a detection opens it with the tools in use
 * and its count, a resolution closes it. Only `detectDrift` calls it, under the workspace's
 * drift lock.
 */
export async function writePolicyDrift(
  tx: DbTx,
  workspaceId: string,
  drift: {
    readonly policyId: string;
    readonly fact: string;
    readonly open: boolean;
    readonly observedHash: string;
    readonly detections: number;
  },
  at: Date,
) {
  if (!drift.open) {
    await tx.orm.public.PolicyDrift.where({ policyId: drift.policyId, fact: drift.fact }).update({
      status: "resolved",
      resolvedAt: at,
    });

    return;
  }

  const detected = {
    status: "open",
    observedHash: drift.observedHash,
    detections: drift.detections,
    detectedAt: at,
    resolvedAt: null,
  };

  await tx.orm.public.PolicyDrift.upsert({
    create: { workspaceId, policyId: drift.policyId, fact: drift.fact, ...detected },
    update: detected,
  });
}

// ─── Trust claims (TrustWriter) ──────────────────────────────────────────────────────────────

/** Each framework and control its requirements link, with the framework's status and the state. */
export async function readClaimTargets(tx: DbTx, workspaceId: string) {
  const rows = await tx.query(
    tx.raw.sql`SELECT DISTINCT f.id AS framework_id, f.status AS framework_status,
        c.id AS control_id, c.state AS control_state
       FROM requirement_control rc
       JOIN requirement r ON r.id = rc.requirement_id
       JOIN framework f ON f.id = r.framework_id
       JOIN control c ON c.id = rc.control_id
      WHERE rc.workspace_id = ${workspaceId}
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
}

/** Locks a workspace's trust claims in id order (spec 8.3). Take the trust lock first. */
export async function lockTrustClaims(tx: DbTx, workspaceId: string) {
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
}

/** Adds claims; a claim that exists for the framework and control stays as it is. */
export async function insertTrustClaims(
  tx: DbTx,
  workspaceId: string,
  claims: readonly {
    readonly id: string;
    readonly frameworkId: string;
    readonly controlId: string;
    readonly reason: string;
  }[],
  at: Date,
) {
  if (claims.length === 0) return;

  const records = json(
    claims.map((claim) => ({
      id: claim.id,
      framework_id: claim.frameworkId,
      control_id: claim.controlId,
      reason: claim.reason,
    })),
  );

  await tx.execute(
    tx.raw.sql`INSERT INTO trust_claim (id, workspace_id, framework_id, control_id, eligible,
        reason, updated_at)
      SELECT r.id, ${workspaceId}, r.framework_id, r.control_id, (r.reason = 'passing'), r.reason,
             ${at.toISOString()}::timestamptz
        FROM jsonb_to_recordset(${records}::jsonb) AS r(id text, framework_id text,
             control_id text, reason text)
      ON CONFLICT (framework_id, control_id) DO NOTHING`
      .affectedCount()
      .build(),
  );
}

/** Sets the reason of locked claims; eligibility follows it, and `updated_at` is the change's. */
export async function updateTrustClaims(
  tx: DbTx,
  claims: readonly { readonly id: string; readonly reason: string }[],
  at: Date,
) {
  if (claims.length === 0) return;

  const records = json(claims.map((claim) => ({ id: claim.id, reason: claim.reason })));

  await tx.execute(
    tx.raw.sql`UPDATE trust_claim t SET reason = r.reason, eligible = (r.reason = 'passing'),
        updated_at = ${at.toISOString()}::timestamptz
       FROM jsonb_to_recordset(${records}::jsonb) AS r(id text, reason text)
      WHERE t.id = r.id`
      .affectedCount()
      .build(),
  );
}

/** Removes claims whose framework no longer links the control. */
export async function deleteTrustClaims(tx: DbTx, ids: readonly string[]) {
  if (ids.length === 0) return;

  await tx.execute(
    tx.raw.sql`DELETE FROM trust_claim
      WHERE id IN (SELECT jsonb_array_elements_text(${json(ids)}::jsonb))`
      .affectedCount()
      .build(),
  );
}

/** Locks a workspace's trust center and reads what the site shows; null before a first publish. */
export async function lockTrustCenter(tx: DbTx, workspaceId: string) {
  const rows = await tx.query(
    tx.raw.sql`SELECT status, content, stale_at FROM trust_center
      WHERE workspace_id = ${workspaceId}
      FOR UPDATE`
      .returnsRow({ status: TEXT, content: JSONB, stale_at: TIME })
      .build(),
  );

  const row = [...rows][0];

  return row ? { status: row.status, content: row.content, staleAt: row.stale_at } : null;
}

/** The site's `stale_at`: the first change since its publish, or null while it is current. */
export async function setTrustCenterStale(tx: DbTx, workspaceId: string, staleAt: Date | null) {
  const record = json({ stale_at: iso(staleAt) });

  await tx.execute(
    tx.raw.sql`UPDATE trust_center t SET stale_at = r.stale_at, updated_at = now()
       FROM jsonb_to_record(${record}::jsonb) AS r(stale_at timestamptz)
      WHERE t.workspace_id = ${workspaceId} AND t.stale_at IS DISTINCT FROM r.stale_at`
      .affectedCount()
      .build(),
  );
}
