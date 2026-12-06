import type { RiskStatus, RiskTreatment } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { RisksStore } from "./risks-store.ts";

/**
 * Risks and risk acceptances (spec 4.8, 9.9, 12). Any member adds and edits risks, including the
 * owner, treatment and review date of hub risks; owners and admins archive, accept and revoke.
 * An acceptance expires within 365 days, and a revoke takes effect at once: it records
 * `risk_acceptance.expired` with the clock's key, so the clock adds nothing later.
 */

export interface RiskScores {
  readonly inherent_likelihood?: number | null | undefined;
  readonly inherent_impact?: number | null | undefined;
  readonly residual_likelihood?: number | null | undefined;
  readonly residual_impact?: number | null | undefined;
}

export interface CreateRiskInput extends RiskScores {
  readonly id: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly scf_risk_id?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly treatment?: RiskTreatment | undefined;
  readonly treatment_note?: string | null | undefined;
  readonly review_due_at?: string | null | undefined;
  readonly control_ids?: readonly string[] | undefined;
}

export interface UpdateRiskInput extends RiskScores {
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly scf_risk_id?: string | null | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly treatment?: RiskTreatment | undefined;
  readonly treatment_note?: string | null | undefined;
  readonly status?: RiskStatus | undefined;
  readonly review_due_at?: string | null | undefined;
  readonly control_ids?: readonly string[] | undefined;
  readonly archived?: boolean | undefined;
}

export interface AcceptRiskInput {
  readonly id: string;
  readonly note?: string | null | undefined;
  readonly residual_likelihood: number;
  readonly residual_impact: number;
  readonly expires_at: string;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface RisksService {
  readonly create: (actor: Actor, input: CreateRiskInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdateRiskInput) => Written;
  readonly accept: (actor: Actor, riskId: string, input: AcceptRiskInput) => Written;
  readonly revokeAcceptance: (actor: Actor, id: string) => Written;
}

export class Risks extends Context.Service<Risks, RisksService>()("@comp/api/risks/Risks") {
  /** Needs `RisksStore`. */
  static readonly layer = Layer.effect(
    Risks,
    Effect.gen(function* () {
      const store = yield* RisksStore;

      const create = Effect.fn("Risks.create")(function* (actor: Actor, input: CreateRiskInput) {
        return txidOf(yield* store.create(actor, input));
      }, dieOnStoreError);

      const update = Effect.fn("Risks.update")(function* (
        actor: Actor,
        id: string,
        input: UpdateRiskInput,
      ) {
        return txidOf(yield* store.update(actor, id, input));
      }, dieOnStoreError);

      const accept = Effect.fn("Risks.accept")(function* (
        actor: Actor,
        riskId: string,
        input: AcceptRiskInput,
      ) {
        return txidOf(yield* store.accept(actor, riskId, input));
      }, dieOnStoreError);

      const revokeAcceptance = Effect.fn("Risks.revokeAcceptance")(function* (
        actor: Actor,
        id: string,
      ) {
        return txidOf(yield* store.revokeAcceptance(actor, id));
      }, dieOnStoreError);

      return Risks.of({ create, update, accept, revokeAcceptance });
    }),
  );
}
