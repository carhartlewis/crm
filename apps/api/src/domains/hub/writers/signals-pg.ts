import {
  ADAPTERS,
  type AdapterLinks,
  type SignalDraft,
  type SourceReaders,
} from "@comp/compliance/adapters";
import { type SourceKind, isOneOf, SEVERITIES, SIGNAL_OUTCOMES } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import { storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import { advisoryLock } from "./columns/locks-pg.ts";
import {
  insertSignal,
  liveSignalSources,
  lockSourceSignals,
  type SignalRow,
  type SignalValues,
  updateSignal,
} from "./columns/signal-columns-pg.ts";
import { emitEvent, type WriteScope } from "./emit-pg.ts";
import { linkedDrafts } from "./links-pg.ts";
import { sameTime } from "./scope.ts";
import type { StoredProof } from "./stored-proof.ts";

/**
 * `SignalWriter` (spec 8.4, 8.10): the only writer of `control_signal`. `refresh` takes the
 * source's advisory lock, reads the source through its adapter, upserts one row per draft and
 * sets `void` on rows the adapter no longer returns. It emits `control_signal.changed` for each
 * row whose outcome or source version changed.
 */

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
const draftsOf = Effect.fnUntraced(function* <K extends SourceKind>(
  tx: DbTx,
  readers: SourceReaders<DbTx>,
  kind: K,
  workspaceId: string,
  sourceId: string,
  now: Date,
) {
  const adapter = ADAPTERS[kind];

  const state = yield* storeCall("hub.readSource", () =>
    readers[kind].read(tx, workspaceId, sourceId),
  );

  const drafts = state === null ? [] : adapter.signals(state, now);

  return {
    links: adapter.links,
    drafts: yield* linkedDrafts(tx, workspaceId, kind, sourceId, adapter.links, drafts),
  };
});

export interface SignalChange {
  readonly id: string;
  readonly outcome: string;
}

/** Brings one source's signals up to date. Returns the rows whose outcome or version changed. */
export const refreshSource = Effect.fn("SignalWriter.refresh")(function* (
  tx: DbTx,
  scope: WriteScope,
  readers: SourceReaders<DbTx>,
  kind: SourceKind,
  sourceId: string,
) {
  const { workspaceId, now } = scope;

  yield* advisoryLock(tx, `${workspaceId}:${kind}:${sourceId}`);

  const { links, drafts } = yield* draftsOf(tx, readers, kind, workspaceId, sourceId, now);
  const linkedBy = LINKED_BY[links.by];
  const existing = yield* lockSourceSignals(tx, workspaceId, kind, sourceId);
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

      yield* insertSignal(tx, {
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

    yield* updateSignal(tx, row.id, values, moved ? now : null);

    if (moved) changes.push({ id: row.id, values });
  }

  for (const row of existing) {
    if (seen.has(row.scfControlId) || row.outcome === "void") continue;

    const values = { ...VOID, linkedBy: row.linkedBy };

    yield* updateSignal(tx, row.id, values, now);
    changes.push({ id: row.id, values });
  }

  for (const change of changes) {
    const { outcome, severity } = change.values;

    if (!isOneOf(SIGNAL_OUTCOMES, outcome)) continue;

    yield* emitEvent(scope, {
      type: "control_signal.changed",
      subjectId: change.id,
      payload: {
        sourceKind: kind,
        outcome,
        severity: severity !== null && isOneOf(SEVERITIES, severity) ? severity : null,
      },
    });
  }

  return changes.map((change): SignalChange => ({ id: change.id, outcome: change.values.outcome }));
});

/**
 * Every source of a kind (reconcile, spec 8.8): refreshes each current source, and the sources
 * that still have live signals but are gone, which become `void`.
 */
export const refreshKind = Effect.fn("SignalWriter.refreshKind")(function* (
  tx: DbTx,
  scope: WriteScope,
  readers: SourceReaders<DbTx>,
  kind: SourceKind,
) {
  const current = yield* storeCall("hub.readSources", () =>
    readers[kind].sources(tx, scope.workspaceId),
  );

  const live = yield* liveSignalSources(tx, scope.workspaceId, kind);
  let changed = 0;

  for (const sourceId of new Set([...current, ...live])) {
    changed += (yield* refreshSource(tx, scope, readers, kind, sourceId)).length;
  }

  return changed;
});
