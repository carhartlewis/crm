import {
  type ControlStatus,
  type EvidenceFrequency,
  isOneOf,
  SEVERITIES,
  SIGNAL_OUTCOMES,
} from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { deriveControl, evidenceState } from "@comp/compliance/state";
import type { DbTx } from "../../txid.ts";
import {
  lockControls,
  lockEvidence,
  writeControlColumns,
  writeEvidenceColumns,
} from "./columns.ts";
import { sameTime, unique, type WriteScope } from "./scope.ts";

/**
 * `ControlStateWriter` (spec 7.0, 8.3): recomputes `evidence.status` and `valid_until`, and the
 * hub columns of controls, from current rows. It locks the controls first and then their
 * evidence items, both in id order, so deliveries for other subjects that share a control take
 * turns. It emits `control.state_changed` only when the state really changes.
 */

const TEXT = "pg/text@1";
const json = <T>(value: T) => JSON.stringify(value);

/** The controls an evidence item serves. */
export async function controlsOfEvidence(
  tx: DbTx,
  workspaceId: string,
  evidenceIds: readonly string[],
) {
  if (evidenceIds.length === 0) return [];

  const rows = await tx.orm.public.EvidenceControl.where({ workspaceId })
    .where((row) => row.evidenceId.in([...evidenceIds]))
    .select("controlId")
    .all();

  return unique(rows.map((row) => row.controlId));
}

/**
 * The writer's locks for a service that changes evidence items and then recomputes them: their
 * controls in id order, then the items (spec 8.3). Taken before the change, so the service never
 * holds an item while it waits for a control that a delivery holds.
 */
export async function lockForEvidence(
  tx: DbTx,
  workspaceId: string,
  evidenceIds: readonly string[],
) {
  await lockControls(tx, workspaceId, await controlsOfEvidence(tx, workspaceId, evidenceIds));
  await lockEvidence(tx, workspaceId, evidenceIds);
}

/** The workspace controls of SCF controls. */
export async function controlsOfScf(tx: DbTx, workspaceId: string, scfIds: readonly string[]) {
  if (scfIds.length === 0) return [];

  const rows = await tx.orm.public.Control.where({ workspaceId })
    .where((row) => row.scfId.in([...scfIds]))
    .select("id")
    .all();

  return rows.map((row) => row.id);
}

/** The controls that a risk's `risk_control` rows link. */
export async function controlsOfRisks(tx: DbTx, workspaceId: string, riskIds: readonly string[]) {
  if (riskIds.length === 0) return [];

  const rows = await tx.orm.public.RiskControl.where({ workspaceId })
    .where((row) => row.riskId.in([...riskIds]))
    .select("controlId")
    .all();

  return unique(rows.map((row) => row.controlId));
}

/** Of these controls, those that a requirement of an active framework links. */
async function inScopeControls(tx: DbTx, workspaceId: string, controlIds: readonly string[]) {
  const rows = await tx.query(
    tx.raw.sql`SELECT DISTINCT rc.control_id FROM requirement_control rc
        JOIN requirement r ON r.id = rc.requirement_id
        JOIN framework f ON f.id = r.framework_id
       WHERE rc.workspace_id = ${workspaceId} AND f.status = 'active'
         AND rc.control_id IN (SELECT jsonb_array_elements_text(${json(controlIds)}::jsonb))`
      .returnsRow({ control_id: TEXT })
      .build(),
  );

  return new Set([...rows].map((row) => row.control_id));
}

export interface RecomputeTarget {
  readonly controlIds: readonly string[];
  /** Items to recompute even when no control is given for them. */
  readonly evidenceIds?: readonly string[];
}

/** Recomputes the target's evidence and controls. Returns the controls whose state changed. */
export async function recomputeControls(
  tx: DbTx,
  scope: WriteScope,
  target: RecomputeTarget,
): Promise<readonly string[]> {
  const { workspaceId, now } = scope;
  const extraItems = target.evidenceIds ?? [];

  const controlIds = unique([
    ...target.controlIds,
    ...(await controlsOfEvidence(tx, workspaceId, extraItems)),
  ]);

  const controls = await lockControls(tx, workspaceId, controlIds);
  const lockedIds = controls.map((control) => control.id);

  const links =
    lockedIds.length === 0
      ? []
      : await tx.orm.public.EvidenceControl.where({ workspaceId })
          .where((row) => row.controlId.in(lockedIds))
          .select("evidenceId", "controlId")
          .all();

  const items = await lockEvidence(
    tx,
    workspaceId,
    unique([...links.map((link) => link.evidenceId), ...extraItems]),
  );

  const itemIds = items.map((item) => item.id);

  const proofs =
    itemIds.length === 0
      ? []
      : await tx.orm.public.EvidenceProof.where({ workspaceId })
          .where((row) => row.evidenceId.in(itemIds))
          .select("evidenceId", "revokedAt", "validUntil")
          .all();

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
      // oxlint-disable-next-line no-await-in-loop -- locked rows, one statement each.
      await writeEvidenceColumns(tx, item.id, derived);
    }

    itemStates.set(item.id, { applicable: item.applicable, ...derived });
  }

  if (controls.length === 0) return [];

  const signals = await tx.orm.public.ControlSignal.where({ workspaceId })
    .where((row) => row.scfControlId.in(controls.map((control) => control.scfId)))
    .select("scfControlId", "outcome", "severity", "fixBy")
    .all();

  const riskLinks = await tx.orm.public.RiskControl.where({ workspaceId })
    .where((row) => row.controlId.in(lockedIds))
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

  const inScope = await inScopeControls(tx, workspaceId, lockedIds);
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

    // oxlint-disable-next-line no-await-in-loop -- locked rows, one statement each.
    await writeControlColumns(tx, control.id, {
      ...derived,
      stateChangedAt: stateChanged ? now : control.stateChangedAt,
    });

    if (!stateChanged) continue;

    changed.push(control.id);

    // oxlint-disable-next-line no-await-in-loop -- in the same transaction, in order.
    await scope.emit({
      type: "control.state_changed",
      subjectId: control.id,
      // SAFETY: `control.state` holds one of `CONTROL_STATES`.
      payload: { from: control.state as typeof derived.state, to: derived.state },
      dedupeKey: DEDUPE_KEYS.state(control.id, now),
    });
  }

  return changed;
}

/** Every control of a workspace, for reconcile. */
export async function workspaceControls(tx: DbTx, workspaceId: string) {
  const rows = await tx.orm.public.Control.where({ workspaceId }).select("id").all();

  return rows.map((row) => row.id);
}
