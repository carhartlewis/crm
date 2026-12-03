import type { RiskStatus, RiskTreatment } from "@comp/core/compliance";
import { addDays } from "../state.ts";
import {
  iso,
  mediumFail,
  type SignalAdapter,
  type SignalDraft,
  summary,
  versionHash,
  voidDraft,
} from "./types.ts";

/**
 * The `risk_register` rule adapter (spec 9.9): one source per workspace (`source_id =
 * <workspaceId>`). The register passes when every open risk has an owner, a treatment and a
 * review date that has not passed. It never blocks a control.
 */

/** The SCF controls (2026.3) the register proves, with the ERL item of each. */
export const RISK_REGISTER_CONTROLS = [
  { control: "RSK-09", evidenceCodes: ["E-RSK-04"] },
  { control: "RSK-11", evidenceCodes: ["E-RSK-03"] },
  { control: "RSK-17", evidenceCodes: ["E-RSK-03"] },
] as const;

/** How long a register proof lasts when no open risk has a review date. */
export const REGISTER_PROOF_DAYS = 90;

export interface RiskRegisterState {
  readonly workspaceId: string;
  readonly risks: readonly {
    readonly id: string;
    readonly title: string;
    readonly status: RiskStatus;
    readonly ownerUserId: string | null;
    readonly treatment: RiskTreatment;
    readonly reviewDueAt: Date | null;
  }[];
}

/** What an open risk lacks, as words; empty when it is complete. */
export function riskGaps(risk: RiskRegisterState["risks"][number], now: Date) {
  const gaps: string[] = [];

  if (risk.ownerUserId === null) gaps.push("an owner");

  if (risk.treatment === "undecided") gaps.push("a treatment");

  if (risk.reviewDueAt === null || risk.reviewDueAt <= now) gaps.push("a review date");

  return gaps;
}

export function riskRegisterSignals(state: RiskRegisterState, now: Date): readonly SignalDraft[] {
  const open = state.risks
    .filter((risk) => risk.status === "open")
    .toSorted((a, b) => a.id.localeCompare(b.id));

  if (open.length === 0) return RISK_REGISTER_CONTROLS.map((rule) => voidDraft(rule.control));

  const sourceVersion = `risks:${versionHash(
    open.map((risk) => `${risk.id}:${risk.treatment}:${iso(risk.reviewDueAt)}`),
  )}`;

  const incomplete = open.filter((risk) => riskGaps(risk, now).length > 0);

  if (incomplete.length > 0) {
    // The signal's summary names the risks; the evidence listener proves only pass signals.
    return RISK_REGISTER_CONTROLS.map((rule) => ({
      ...mediumFail(rule.control, sourceVersion),
      proof: {
        summary: summary(
          `Risks that need an owner, a treatment or a review date: ${incomplete
            .map((risk) => risk.title)
            .join(", ")}.`,
        ),
        details: { riskIds: incomplete.map((risk) => risk.id) },
        validUntil: null,
      },
    }));
  }

  const earliest = open
    .flatMap((risk) => (risk.reviewDueAt ? [risk.reviewDueAt] : []))
    .reduce<Date | null>((min, date) => (min === null || date < min ? date : min), null);

  const treatments: Record<string, number> = {};

  for (const risk of open) treatments[risk.treatment] = (treatments[risk.treatment] ?? 0) + 1;

  const count = open.length === 1 ? "1 open risk has" : `${open.length} open risks have`;

  return RISK_REGISTER_CONTROLS.map(
    (rule): SignalDraft => ({
      scfControlId: rule.control,
      outcome: "pass",
      severity: null,
      fixBy: null,
      riskAcceptanceId: null,
      evidenceCodes: rule.evidenceCodes,
      proof: {
        summary: summary(`${count} an owner, a treatment and a review date.`),
        details: {
          riskIds: open.map((risk) => risk.id),
          treatments,
          earliestReviewDueAt: earliest ? earliest.toISOString() : null,
        },
        validUntil: earliest ?? addDays(now, REGISTER_PROOF_DAYS),
      },
      sourceVersion,
    }),
  );
}

export const riskRegisterAdapter: SignalAdapter<"risk_register", RiskRegisterState> = {
  kind: "risk_register",
  events: [
    "risk.created",
    "risk.updated",
    "risk.closed",
    "risk.accepted",
    "risk_acceptance.expired",
  ],
  sourcesOf: (event) => [event.workspaceId],
  links: { by: "rule", controls: RISK_REGISTER_CONTROLS.map((rule) => rule.control) },
  signals: riskRegisterSignals,
};
