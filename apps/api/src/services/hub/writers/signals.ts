import {
  ADAPTERS,
  type AdapterLinks,
  type SignalDraft,
  type SourceReaders,
} from "@comp/compliance/adapters";
import { type SourceKind, isOneOf, SEVERITIES, SIGNAL_OUTCOMES } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Option, Schema } from "effect";
import type { DbTx } from "../../txid.ts";
import {
  advisoryLock,
  insertSignal,
  liveSignalSources,
  lockSourceSignals,
  type SignalRow,
  type SignalValues,
  updateSignal,
} from "./columns.ts";
import { linkedDrafts } from "./links.ts";
import { sameTime, type WriteScope } from "./scope.ts";

/**
 * `SignalWriter` (spec 8.4, 8.10): the only writer of `control_signal`. `refresh` takes the
 * source's advisory lock, reads the source through its adapter, upserts one row per draft and
 * sets `void` on rows the adapter no longer returns. It emits `control_signal.changed` for each
 * row whose outcome or source version changed.
 */

/** What `proof_details` keeps besides the proof's own details, for the `evidence` listener. */
export interface StoredProof {
  readonly details: unknown;
  /** The ERL items the signal proves (8.4). */
  readonly evidenceCodes: readonly string[];
  /** The draft's `validUntil`, ISO; null means the control cadence decides. */
  readonly validUntil: string | null;
  /** The draft's `collectedAt`, ISO; absent or null means the write time. */
  readonly collectedAt?: string | null;
}

const StoredProofSchema = Schema.Struct({
  details: Schema.Unknown,
  evidenceCodes: Schema.Array(Schema.String),
  validUntil: Schema.NullOr(Schema.String),
  collectedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** The stored proof of a signal row (`proof_details`), or none when it holds no proof. */
export const storedProof = (details: StoredProofRow) =>
  Option.getOrNull(decodeStoredProof(details));

/** `proof_details` as the ORM reads it. */
export type StoredProofRow = Parameters<typeof decodeStoredProof>[0];

const decodeStoredProof = Schema.decodeUnknownOption(StoredProofSchema);

const LINKED_BY: Readonly<Record<AdapterLinks["by"], string>> = {
  rule: "rule",
  source: "member",
  jev: "jev",
};

function valuesOf(
  draft: SignalDraft,
  linkedBy: string,
  linkConfidence: number | null,
): SignalValues {
  let proof: StoredProof | null = null;

  if (draft.proof) {
    proof = {
      details: draft.proof.details,
      evidenceCodes: draft.evidenceCodes ?? [],
      validUntil: draft.proof.validUntil ? draft.proof.validUntil.toISOString() : null,
    };

    // Kept only when the draft names it, so the proofs of other sources keep their stored form.
    if (draft.proof.collectedAt) {
      proof = { ...proof, collectedAt: draft.proof.collectedAt.toISOString() };
    }
  }

  return {
    linkedBy,
    linkConfidence,
    outcome: draft.outcome,
    severity: draft.severity,
    fixBy: draft.fixBy,
    riskAcceptanceId: draft.riskAcceptanceId,
    proofSummary: draft.proof ? draft.proof.summary : null,
    proofDetails: proof,
    sourceVersion: draft.sourceVersion,
  };
}

const VOID: Omit<SignalValues, "linkedBy"> = {
  linkConfidence: null,
  outcome: "void",
  severity: null,
  fixBy: null,
  riskAcceptanceId: null,
  proofSummary: null,
  proofDetails: null,
  sourceVersion: "void",
};

const sameValues = (row: SignalRow, values: SignalValues) =>
  row.linkedBy === values.linkedBy &&
  row.linkConfidence === values.linkConfidence &&
  row.outcome === values.outcome &&
  row.severity === values.severity &&
  sameTime(row.fixBy, values.fixBy) &&
  row.riskAcceptanceId === values.riskAcceptanceId &&
  row.proofSummary === values.proofSummary &&
  row.sourceVersion === values.sourceVersion &&
  JSON.stringify(row.proofDetails ?? null) === JSON.stringify(values.proofDetails ?? null);

/**
 * The adapter's drafts for a source, each with its control, or none when the source is gone. A
 * Jev source gets one draft per active link (spec 9.1.6).
 */
async function draftsOf<K extends SourceKind>(
  tx: DbTx,
  readers: SourceReaders<DbTx>,
  kind: K,
  workspaceId: string,
  sourceId: string,
  now: Date,
) {
  const adapter = ADAPTERS[kind];
  const state = await readers[kind].read(tx, workspaceId, sourceId);
  const drafts = state === null ? [] : adapter.signals(state, now);

  return {
    links: adapter.links,
    drafts: await linkedDrafts(tx, workspaceId, kind, sourceId, adapter.links, drafts),
  };
}

export interface SignalChange {
  readonly id: string;
  readonly outcome: string;
}

/** Brings one source's signals up to date. Returns the rows whose outcome or version changed. */
export async function refreshSource(
  tx: DbTx,
  scope: WriteScope,
  readers: SourceReaders<DbTx>,
  kind: SourceKind,
  sourceId: string,
): Promise<readonly SignalChange[]> {
  const { workspaceId, now } = scope;

  await advisoryLock(tx, `${workspaceId}:${kind}:${sourceId}`);

  const { links, drafts } = await draftsOf(tx, readers, kind, workspaceId, sourceId, now);
  const linkedBy = LINKED_BY[links.by];
  const existing = await lockSourceSignals(tx, workspaceId, kind, sourceId);
  const byControl = new Map(existing.map((row) => [row.scfControlId, row]));
  const seen = new Set<string>();
  const changes: { id: string; values: SignalValues }[] = [];

  for (const item of drafts) {
    const { draft } = item;

    if (seen.has(draft.scfControlId)) continue;

    seen.add(draft.scfControlId);

    const values = valuesOf(draft, item.linkedBy ?? linkedBy, item.confidence);
    const row = byControl.get(draft.scfControlId);

    if (!row) {
      // A source that was never seen and is void has nothing to say.
      if (values.outcome === "void") continue;

      const id = createId(ID_PREFIXES.control_signal);

      // oxlint-disable-next-line no-await-in-loop -- under the source's lock, in order.
      await insertSignal(tx, {
        ...values,
        id,
        workspaceId,
        scfControlId: draft.scfControlId,
        sourceKind: kind,
        sourceId,
        observedAt: now,
      });
      changes.push({ id, values });
      continue;
    }

    if (sameValues(row, values)) continue;

    const moved = row.outcome !== values.outcome || row.sourceVersion !== values.sourceVersion;

    // oxlint-disable-next-line no-await-in-loop -- locked rows, in order.
    await updateSignal(tx, row.id, values, moved ? now : null);

    if (moved) changes.push({ id: row.id, values });
  }

  for (const row of existing) {
    if (seen.has(row.scfControlId) || row.outcome === "void") continue;

    const values = { ...VOID, linkedBy: row.linkedBy };

    // oxlint-disable-next-line no-await-in-loop -- locked rows, in order.
    await updateSignal(tx, row.id, values, now);
    changes.push({ id: row.id, values });
  }

  for (const change of changes) {
    const { outcome, severity } = change.values;

    if (!isOneOf(SIGNAL_OUTCOMES, outcome)) continue;

    // oxlint-disable-next-line no-await-in-loop -- in the same transaction, in order.
    await scope.emit({
      type: "control_signal.changed",
      subjectId: change.id,
      payload: {
        sourceKind: kind,
        outcome,
        severity: severity !== null && isOneOf(SEVERITIES, severity) ? severity : null,
      },
    });
  }

  return changes.map((change) => ({ id: change.id, outcome: change.values.outcome }));
}

/**
 * Every source of a kind (reconcile, spec 8.8): refreshes each current source, and the sources
 * that still have live signals but are gone, which become `void`.
 */
export async function refreshKind(
  tx: DbTx,
  scope: WriteScope,
  readers: SourceReaders<DbTx>,
  kind: SourceKind,
) {
  const current = await readers[kind].sources(tx, scope.workspaceId);
  const live = await liveSignalSources(tx, scope.workspaceId, kind);
  let changed = 0;

  for (const sourceId of new Set([...current, ...live])) {
    // oxlint-disable-next-line no-await-in-loop -- one source lock at a time.
    changed += (await refreshSource(tx, scope, readers, kind, sourceId)).length;
  }

  return changed;
}
