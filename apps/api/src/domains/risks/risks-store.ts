import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type { AcceptRiskInput, CreateRiskInput, UpdateRiskInput } from "./risks.ts";
import { pgRisksStore } from "./risks-store-pg.ts";

/** The port for risks and risk acceptances: each call writes in one transaction. */
export interface RisksStoreService {
  readonly create: (actor: Actor, input: CreateRiskInput) => WriteCall<void>;
  readonly update: (actor: Actor, id: string, input: UpdateRiskInput) => WriteCall<void>;
  readonly accept: (actor: Actor, riskId: string, input: AcceptRiskInput) => WriteCall<void>;
  readonly revokeAcceptance: (actor: Actor, id: string) => WriteCall<void>;
}

export class RisksStore extends Context.Service<RisksStore, RisksStoreService>()(
  "@comp/api/risks/RisksStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    RisksStore,
    Effect.gen(function* () {
      return pgRisksStore(yield* ComplianceKit);
    }),
  );
}
