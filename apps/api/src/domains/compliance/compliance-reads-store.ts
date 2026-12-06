import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance-kit.ts";
import { pgComplianceReadsStore } from "./compliance-reads-store-pg.ts";

/**
 * The port for the agent's compliance reads (spec 11): each read runs in one transaction after
 * the membership check and fails with a refusal or a `StoreError`. Its shape is the adapter's.
 */
export type ComplianceReadsStoreService = ReturnType<typeof pgComplianceReadsStore>;

export class ComplianceReadsStore extends Context.Service<
  ComplianceReadsStore,
  ComplianceReadsStoreService
>()("@comp/api/compliance/ComplianceReadsStore") {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    ComplianceReadsStore,
    Effect.gen(function* () {
      return pgComplianceReadsStore(yield* ComplianceKit);
    }),
  );
}
