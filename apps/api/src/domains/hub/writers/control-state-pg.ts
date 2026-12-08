import {
  type ControlStatus,
  type EvidenceFrequency,
  isOneOf,
  SEVERITIES,
  SIGNAL_OUTCOMES,
} from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { deriveControl, evidenceState } from "@comp/compliance/state";
import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../platform/failures.ts";
import type { DbTx } from "../../../platform/txid.ts";
import {
  lockControls,
  lockEvidence,
  writeControlColumns,
  writeEvidenceColumns,
} from "./columns/control-columns-pg.ts";
import { emitEvent, type WriteScope } from "./emit-pg.ts";
import { sameTime, unique } from "./scope.ts";

/**
 * `ControlStateWriter` (spec 7.0, 8.3): recomputes `evidence.status` and `valid_until`, and the
 * hub columns of controls, from current rows. It locks the controls first and then their
 * evidence items, both in id order, so deliveries for other subjects that share a control take
 * turns. It emits `control.state_changed` only when the state really changes.
 */

const TEXT = "pg/text@1";
const json = <T>(value: T) => JSON.stringify(value);

/** The controls an evidence item serves. */
export const controlsOfEvidence = (
  tx: DbTx,
  workspaceId: string,
  evidenceIds: readonly string[],
): Effect.Effect<string[], StoreError> =>
  evidenceIds.length === 0
    ? Effect.succeed([])
    : storeCall("hub.controlsOfEvidence", async () => {
        const rows = await tx.orm.public.EvidenceControl.where({ workspaceId })
          .where((row) => row.evidenceId.in([...evidenceIds]))
          .select("controlId")
          .all();

        return unique(rows.map((row) => row.controlId));
      });

/**
 * The writer's locks for a service that changes evidence items and then recomputes them: their
 * controls in id order, then the items (spec 8.3). Taken before the change, so the service never
 * holds an item while it waits for a control that a delivery holds.
 */
export const lockForEvidence = Effect.fn("ControlStateWriter.lockForEvidence")(function* (
  tx: DbTx,
  workspaceId: string,
  evidenceIds: readonly string[],
) {
  yield* lockControls(tx, workspaceId, yield* controlsOfEvidence(tx, workspaceId, evidenceIds));
  yield* lockEvidence(tx, workspaceId, evidenceIds);
});

/** The workspace controls of SCF controls. */
export const controlsOfScf = (
  tx: DbTx,
  workspaceId: string,
  scfIds: readonly string[],
): Effect.Effect<string[], StoreError> =>
  scfIds.length === 0
    ? Effect.succeed([])
    : storeCall("hub.controlsOfScf", async () => {
        const rows = await tx.orm.public.Control.where({ workspaceId })
          .where((row) => row.scfId.in([...scfIds]))
          .select("id")
          .all();

        return rows.map((row) => row.id);
      });

/** The controls that a risk's `risk_control` rows link. */
export const controlsOfRisks = (
  tx: DbTx,
  workspaceId: string,
  riskIds: readonly string[],
): Effect.Effect<string[], StoreError> =>
  riskIds.length === 0
    ? Effect.succeed([])
    : storeCall("hub.controlsOfRisks", async () => {
        const rows = await tx.orm.public.RiskControl.where({ workspaceId })
          .where((row) => row.riskId.in([...riskIds]))
          .select("controlId")
          .all();

        return unique(rows.map((row) => row.controlId));
      });

/** The evidence links of locked controls. */
const evidenceLinks = (tx: DbTx, workspaceId: string, controlIds: readonly string[]) =>
  storeCall("hub.evidenceLinks", () =>
    controlIds.length === 0
      ? Promise.resolve([])
      : tx.orm.public.EvidenceControl.where({ workspaceId })
          .where((row) => row.controlId.in([...controlIds]))
          .select("evidenceId", "controlId")
          .all(),
  );

/** The proofs of locked evidence items. */
const itemProofs = (tx: DbTx, workspaceId: string, itemIds: readonly string[]) =>
  storeCall("hub.itemProofs", () =>
    itemIds.length === 0
      ? Promise.resolve([])
      : tx.orm.public.EvidenceProof.where({ workspaceId })
          .where((row) => row.evidenceId.in([...itemIds]))
          .select("evidenceId", "revokedAt", "validUntil")
          .all(),
  );

/**
 * What the state of locked controls derives from besides their items: the signals of their SCF
 * controls, their risks' acceptances, and which ones a requirement of an active framework links.
 */
const controlFacts = (
  tx: DbTx,
  workspaceId: string,
  scfIds: readonly string[],
  controlIds: readonly string[],
) =>
  storeCall("hub.controlFacts", async () => {
    const signals = await tx.orm.public.ControlSignal.where({ workspaceId })
      .where((row) => row.scfControlId.in([...scfIds]))
      .select("scfControlId", "outcome", "severity", "fixBy")
      .all();

    const riskLinks = await tx.orm.public.RiskControl.where({ workspaceId })
      .where((row) => row.controlId.in([...controlIds]))
      .select("riskId", "controlId")
      .all();

    const riskIds = unique(riskLinks.map((link) => link.riskId));

    const acceptances =
      riskIds.length === 0
        ? []
        : await tx.orm.public.RiskAcceptance.where({ workspaceId })
            .where((row) => row.riskId.in(riskIds))
            .select("riskId", "expiresAt", "revokedAt")
            .all();

    // Of these controls, those that a live requirement of an active framework links, by a live
    // link (ADR 0067).
    const inScope = await tx.query(
      tx.raw.sql`SELECT DISTINCT rc.control_id FROM requirement_control rc
          JOIN requirement r ON r.id = rc.requirement_id
          JOIN framework f ON f.id = r.framework_id
         WHERE rc.workspace_id = ${workspaceId} AND f.status = 'active'
           AND rc.removed_at IS NULL AND r.removed_at IS NULL
           AND rc.control_id IN (SELECT jsonb_array_elements_text(${json(controlIds)}::jsonb))`
        .returnsRow({ control_id: TEXT })
        .build(),
    );

    return {
      signals,
      riskLinks,
      acceptances,
      inScope: new Set([...inScope].map((row) => row.control_id)),
    };
  });

export interface RecomputeTarget {
  readonly controlIds: readonly string[];
  /** Items to recompute even when no control is given for them. */
  readonly evidenceIds?: readonly string[];
}

/** Recomputes the target's evidence and controls. Returns the controls whose state changed. */
export const recomputeControls = Effect.fn("ControlStateWriter.recompute")(function* (
  tx: DbTx,
  scope: WriteScope,
  target: RecomputeTarget,
): Effect.fn.Return<readonly string[], StoreError> {
  const { workspaceId, now } = scope;
  const extraItems = target.evidenceIds ?? [];

  const controlIds = unique([
    ...target.controlIds,
    ...(yield* controlsOfEvidence(tx, workspaceId, extraItems)),
  ]);

  const controls = yield* lockControls(tx, workspaceId, controlIds);
  const lockedIds = controls.map((control) => control.id);
  const links = yield* evidenceLinks(tx, workspaceId, lockedIds);

  const items = yield* lockEvidence(
    tx,
    workspaceId,
    unique([...links.map((link) => link.evidenceId), ...extraItems]),
  );

  const proofs = yield* itemProofs(
    tx,
    workspaceId,
    items.map((item) => item.id),
  );

  const itemStates = new Map<
    string,
    {
      applicable: boolean;
      status: ReturnType<typeof evidenceState>["status"];
      validUntil: Date | null;
    }
  >();

  for (const item of items) {
    const derived = evidenceState(
      proofs.filter((proof) => proof.evidenceId === item.id),
      // SAFETY: `evidence.frequency` holds one of `EVIDENCE_FREQUENCIES` (ADR 0023 rules).
      item.frequency as EvidenceFrequency,
      now,
    );

    if (derived.status !== item.status || !sameTime(derived.validUntil, item.validUntil)) {
      yield* writeEvidenceColumns(tx, item.id, derived);
    }

    itemStates.set(item.id, { applicable: item.applicable, ...derived });
  }

  if (controls.length === 0) return [];

  const { signals, riskLinks, acceptances, inScope } = yield* controlFacts(
    tx,
    workspaceId,
    controls.map((control) => control.scfId),
    lockedIds,
  );

  const changed: string[] = [];

  for (const control of controls) {
    const risks = new Set(
      riskLinks.filter((link) => link.controlId === control.id).map((link) => link.riskId),
    );

    const derived = deriveControl(
      {
        // SAFETY: `control.status` holds one of `CONTROL_STATUSES`.
        status: control.status as ControlStatus,
        items: links
          .filter((link) => link.controlId === control.id)
          .flatMap((link) => {
            const item = itemStates.get(link.evidenceId);

            return item ? [item] : [];
          }),
        signals: signals.flatMap((signal) =>
          signal.scfControlId === control.scfId && isOneOf(SIGNAL_OUTCOMES, signal.outcome)
            ? [
                {
                  outcome: signal.outcome,
                  severity:
                    signal.severity !== null && isOneOf(SEVERITIES, signal.severity)
                      ? signal.severity
                      : null,
                  fixBy: signal.fixBy,
                },
              ]
            : [],
        ),
        acceptances: acceptances.filter((acceptance) => risks.has(acceptance.riskId)),
        inScope: inScope.has(control.id),
      },
      now,
    );

    const stateChanged = derived.state !== control.state;

    const same =
      !stateChanged &&
      derived.inScope === control.inScope &&
      derived.evidenceStatus === control.evidenceStatus &&
      sameTime(derived.evidenceDueAt, control.evidenceDueAt) &&
      derived.openSignals === control.openSignals &&
      derived.blockingSignals === control.blockingSignals &&
      sameTime(derived.acceptedUntil, control.acceptedUntil);

    if (same) continue;

    yield* writeControlColumns(tx, control.id, {
      ...derived,
      stateChangedAt: stateChanged ? now : control.stateChangedAt,
    });

    if (!stateChanged) continue;

    changed.push(control.id);

    yield* emitEvent(scope, {
      type: "control.state_changed",
      subjectId: control.id,
      // SAFETY: `control.state` holds one of `CONTROL_STATES`.
      payload: { from: control.state as typeof derived.state, to: derived.state },
      dedupeKey: DEDUPE_KEYS.state(control.id, now),
    });
  }

  return changed;
});

/** Every control of a workspace, for reconcile. */
export const workspaceControls = (tx: DbTx, workspaceId: string) =>
  storeCall("hub.workspaceControls", async () => {
    const rows = await tx.orm.public.Control.where({ workspaceId }).select("id").all();

    return rows.map((row) => row.id);
  });
