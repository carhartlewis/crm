import type { TrustCenterContent, TrustCenterState, TrustClaimInfo } from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { StoreCall, WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type { ListClaimsQuery } from "./trust-center.ts";
import { pgTrustCenterStore } from "./trust-center-store-pg.ts";

/** The port for the trust center: each call reads or writes in one transaction. */
export interface TrustCenterStoreService {
  readonly state: (actor: Actor) => StoreCall<TrustCenterState>;
  readonly claims: (actor: Actor, query: ListClaimsQuery) => StoreCall<readonly TrustClaimInfo[]>;
  readonly content: (actor: Actor) => StoreCall<TrustCenterContent>;
  /** Publishes the current content; the result is the new revision. */
  readonly publish: (actor: Actor) => WriteCall<number>;
  readonly withdraw: (actor: Actor) => WriteCall<void>;
}

export class TrustCenterStore extends Context.Service<TrustCenterStore, TrustCenterStoreService>()(
  "@comp/api/trust-center/TrustCenterStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    TrustCenterStore,
    Effect.gen(function* () {
      return pgTrustCenterStore(yield* ComplianceKit);
    }),
  );
}
