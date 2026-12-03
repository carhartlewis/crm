import type {
  ControlEvidenceStatus,
  ControlState,
  ControlStatus,
  EvidenceFrequency,
  EvidenceStatus,
  PersonCheckStatus,
  Severity,
  SignalOutcome,
} from "@comp/core/compliance";
import { statusCredit } from "./score.ts";

/**
 * The derived state of evidence and controls (spec 7.0): the columns `ControlStateWriter` writes.
 * Pure and client-safe, so tests, the API and the browser read the same rules.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * DAY_MS);
}

/** The window before `valid_until` in which an item is due soon, in days; null for `once`. */
export const EVIDENCE_WINDOW_DAYS: Readonly<Record<EvidenceFrequency, number | null>> = {
  once: null,
  monthly: 7,
  quarterly: 14,
  semi_annual: 21,
  yearly: 30,
};

const PERIOD_MONTHS: Readonly<Record<Exclude<EvidenceFrequency, "once">, number>> = {
  monthly: 1,
  quarterly: 3,
  semi_annual: 6,
  yearly: 12,
};

/** A date plus whole months, in UTC; the 31st of a short month falls back to its last day. */
export function addMonths(date: Date, months: number) {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();

  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);

  const last = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();

  result.setUTCDate(Math.min(day, last));

  return result;
}

/** A member proof's `valid_until`: one frequency period after it was collected; null for `once`. */
export function memberProofValidUntil(collectedAt: Date, frequency: EvidenceFrequency) {
  return frequency === "once" ? null : addMonths(collectedAt, PERIOD_MONTHS[frequency]);
}

/** A control's cadence (`annual`, `semi_annual`, `quarterly`) in months; null for none. */
export function cadenceMonths(cadence: string | null) {
  switch (cadence) {
    case "annual":
      return 12;
    case "semi_annual":
      return 6;
    case "quarterly":
      return 3;
    default:
      return null;
  }
}

/** A signal proof's `valid_until`: its draft's, else its collection plus the control cadence. */
export function signalProofValidUntil(
  draftValidUntil: Date | null,
  collectedAt: Date,
  cadence: string | null,
) {
  if (draftValidUntil) return draftValidUntil;

  const months = cadenceMonths(cadence);

  return months === null ? null : addMonths(collectedAt, months);
}

/** One proof, as the evidence rules read it. */
export interface ProofState {
  readonly revokedAt: Date | null;
  readonly validUntil: Date | null;
}

/** A proof that counts: not revoked, and with no `valid_until` or one later than now. */
export function isCountingProof(proof: ProofState, now: Date) {
  return proof.revokedAt === null && (proof.validUntil === null || proof.validUntil > now);
}

export interface EvidenceDerived {
  readonly status: EvidenceStatus;
  readonly validUntil: Date | null;
}

const latest = (dates: readonly Date[]) =>
  dates.reduce<Date | null>((max, date) => (max === null || date > max ? date : max), null);

/** `evidence.status` and `evidence.valid_until` (7.0): the first row of the table that matches. */
export function evidenceState(
  proofs: readonly ProofState[],
  frequency: EvidenceFrequency,
  now: Date,
): EvidenceDerived {
  const live = proofs.filter((proof) => proof.revokedAt === null);

  if (live.length === 0) return { status: "none", validUntil: null };

  const counting = live.filter((proof) => isCountingProof(proof, now));

  if (counting.length === 0) {
    return {
      status: "expired",
      validUntil: latest(live.flatMap((proof) => (proof.validUntil ? [proof.validUntil] : []))),
    };
  }

  if (counting.some((proof) => proof.validUntil === null)) {
    return { status: "current", validUntil: null };
  }

  const validUntil = latest(
    counting.flatMap((proof) => (proof.validUntil ? [proof.validUntil] : [])),
  );

  const window = EVIDENCE_WINDOW_DAYS[frequency];

  if (validUntil && window !== null && addDays(validUntil, -window) <= now) {
    return { status: "due_soon", validUntil };
  }

  return { status: "current", validUntil };
}

/** One evidence item of a control, as the control rules read it. */
export interface ItemState {
  /** `not_applicable_reason` is empty. A paused item is still applicable. */
  readonly applicable: boolean;
  readonly status: EvidenceStatus;
  readonly validUntil: Date | null;
}

export interface ControlEvidenceDerived {
  readonly evidenceStatus: ControlEvidenceStatus;
  readonly evidenceDueAt: Date | null;
}

/** `control.evidence_status` and `control.evidence_due_at` (7.0), over its applicable items. */
export function controlEvidence(items: readonly ItemState[]): ControlEvidenceDerived {
  const applicable = items.filter((item) => item.applicable);

  const evidenceDueAt = applicable
    .filter((item) => item.status === "current" || item.status === "due_soon")
    .flatMap((item) => (item.validUntil ? [item.validUntil] : []))
    .reduce<Date | null>((min, date) => (min === null || date < min ? date : min), null);

  // A control with no applicable item needs no proof.
  if (applicable.length === 0) return { evidenceStatus: "current", evidenceDueAt };

  if (applicable.every((item) => item.status === "none")) {
    return { evidenceStatus: "none", evidenceDueAt };
  }

  if (applicable.some((item) => item.status === "none" || item.status === "expired")) {
    return { evidenceStatus: "incomplete", evidenceDueAt };
  }

  if (applicable.some((item) => item.status === "due_soon")) {
    return { evidenceStatus: "due_soon", evidenceDueAt };
  }

  return { evidenceStatus: "current", evidenceDueAt };
}

/** One signal of a control, as the counts read it. */
export interface SignalState {
  readonly outcome: SignalOutcome;
  readonly severity: Severity | null;
  readonly fixBy: Date | null;
}

export interface SignalCounts {
  /** Signals with outcome `fail`. */
  readonly openSignals: number;
  /** Of those, `high` or `critical` with `fix_by` at or before now. */
  readonly blockingSignals: number;
  /** Signals with outcome `accepted`, which are never open and never block. */
  readonly acceptedSignals: number;
}

export function signalCounts(signals: readonly SignalState[], now: Date): SignalCounts {
  const open = signals.filter((signal) => signal.outcome === "fail");

  return {
    openSignals: open.length,
    blockingSignals: open.filter(
      (signal) =>
        (signal.severity === "high" || signal.severity === "critical") &&
        signal.fixBy !== null &&
        signal.fixBy <= now,
    ).length,
    acceptedSignals: signals.filter((signal) => signal.outcome === "accepted").length,
  };
}

/** One risk acceptance on a risk that `risk_control` links to the control. */
export interface AcceptanceState {
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
}

/** `control.accepted_until`: the latest expiry of an acceptance that is live now; else null. */
export function acceptedUntil(acceptances: readonly AcceptanceState[], now: Date) {
  return latest(
    acceptances.flatMap((acceptance) =>
      acceptance.revokedAt === null && acceptance.expiresAt > now ? [acceptance.expiresAt] : [],
    ),
  );
}

/** A check that counts: `passed` or `exempt`, with no `valid_until` or one later than now. */
export function isCountingCheck(
  check: { readonly status: PersonCheckStatus; readonly validUntil: Date | null },
  now: Date,
) {
  return (
    (check.status === "passed" || check.status === "exempt") &&
    (check.validUntil === null || check.validUntil > now)
  );
}

export interface ControlStateInput extends SignalCounts {
  readonly status: ControlStatus;
  readonly evidenceStatus: ControlEvidenceStatus;
}

/**
 * `control.state` (7.0), the first row that matches. The status credit is the credit of 7.1
 * before the blocking cap, so a fail signal before its fix-by date gives `incomplete`.
 */
export function controlState(control: ControlStateInput): ControlState {
  if (control.status === "not_applicable") return "not_applicable";

  if (control.blockingSignals > 0) return "failing";

  const credit = statusCredit(control);

  if (credit === 1 && control.openSignals === 0 && control.acceptedSignals > 0) return "accepted";

  if (credit === 1 && control.openSignals === 0) return "passing";

  return "incomplete";
}

/** Everything `ControlStateWriter.recompute` writes on a control, from its current rows. */
export interface ControlRows {
  readonly status: ControlStatus;
  readonly items: readonly ItemState[];
  readonly signals: readonly SignalState[];
  readonly acceptances: readonly AcceptanceState[];
  /** A `requirement_control` row of an active framework links the control. */
  readonly inScope: boolean;
}

export interface ControlDerived extends ControlEvidenceDerived {
  readonly inScope: boolean;
  readonly state: ControlState;
  readonly openSignals: number;
  readonly blockingSignals: number;
  readonly acceptedUntil: Date | null;
}

export function deriveControl(rows: ControlRows, now: Date): ControlDerived {
  const evidence = controlEvidence(rows.items);
  const counts = signalCounts(rows.signals, now);

  return {
    ...evidence,
    inScope: rows.inScope,
    openSignals: counts.openSignals,
    blockingSignals: counts.blockingSignals,
    acceptedUntil: acceptedUntil(rows.acceptances, now),
    state: controlState({
      status: rows.status,
      evidenceStatus: evidence.evidenceStatus,
      ...counts,
    }),
  };
}
