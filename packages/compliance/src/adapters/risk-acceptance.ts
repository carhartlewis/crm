import { type SignalAdapter, type SignalDraft, summary, voidDraft } from "./types.ts";

/**
 * The `risk_acceptance` rule adapter (spec 9.9): one source per acceptance. It passes while the
 * acceptance is live, and is void once it is revoked or expired, which revokes its proof.
 */

/** The SCF control (2026.3) an acceptance proves, with its ERL item. */
export const RISK_ACCEPTANCE_CONTROL = {
  control: "GOV-04.2",
  evidenceCodes: ["E-GOV-06"],
} as const;

export interface RiskAcceptanceState {
  readonly acceptance: {
    readonly id: string;
    readonly riskId: string;
    readonly acceptedById: string | null;
    readonly note: string | null;
    readonly expiresAt: Date;
    readonly revokedAt: Date | null;
  };
  readonly risk: { readonly id: string; readonly title: string };
}

export function riskAcceptanceSignals(
  state: RiskAcceptanceState,
  now: Date,
): readonly SignalDraft[] {
  const { acceptance, risk } = state;
  const { control, evidenceCodes } = RISK_ACCEPTANCE_CONTROL;

  if (acceptance.revokedAt !== null) return [voidDraft(control, "revoked")];

  if (acceptance.expiresAt <= now) return [voidDraft(control, "expired")];

  return [
    {
      scfControlId: control,
      outcome: "pass",
      severity: null,
      fixBy: null,
      riskAcceptanceId: acceptance.id,
      evidenceCodes,
      proof: {
        summary: summary(
          `${risk.title} is accepted until ${acceptance.expiresAt.toISOString().slice(0, 10)}.`,
        ),
        details: {
          acceptanceId: acceptance.id,
          riskId: risk.id,
          acceptedById: acceptance.acceptedById,
          note: acceptance.note,
          expiresAt: acceptance.expiresAt.toISOString(),
        },
        validUntil: acceptance.expiresAt,
      },
      sourceVersion: `accepted:${acceptance.id}:${acceptance.expiresAt.toISOString()}`,
    },
  ];
}

export const riskAcceptanceAdapter: SignalAdapter<"risk_acceptance", RiskAcceptanceState> = {
  kind: "risk_acceptance",
  events: ["risk.accepted", "risk_acceptance.expired"],
  sourcesOf: (event) => [event.subjectId],
  links: { by: "rule", controls: [RISK_ACCEPTANCE_CONTROL.control] },
  signals: riskAcceptanceSignals,
};
