import type { TrustCenterContent, TrustCenterState, TrustClaimInfo } from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { TrustCenterStore } from "./trust-center-store.ts";

/**
 * The trust center (spec 9.7, 11, 12). Any member reads the publish state, the claims and the
 * content that publishing now would show. Owners and admins publish, which copies that content
 * into `trust_center.content`: the record of which claims, subprocessors and policies the site
 * shows, which `trust-claims` compares with to mark the site stale and to tell a lost claim.
 * Publishing syncs the claims under the trust lock first (`publishTrustContent`), so it never
 * copies claims that a sync is halfway through or has not run for yet.
 * The public site itself is its own spec.
 */

export interface ListClaimsQuery {
  readonly framework_id?: string | undefined;
  readonly eligible?: "true" | "false" | undefined;
}

export interface TrustCenterService {
  readonly state: (actor: Actor) => Effect.Effect<TrustCenterState, ComplianceError>;
  readonly claims: (
    actor: Actor,
    query: ListClaimsQuery,
  ) => Effect.Effect<readonly TrustClaimInfo[], ComplianceError>;
  readonly content: (actor: Actor) => Effect.Effect<TrustCenterContent, ComplianceError>;
  readonly publish: (
    actor: Actor,
  ) => Effect.Effect<{ readonly revision: number; readonly txid: number }, ComplianceError>;
  readonly withdraw: (actor: Actor) => Effect.Effect<{ readonly txid: number }, ComplianceError>;
}

export class TrustCenter extends Context.Service<TrustCenter, TrustCenterService>()(
  "@comp/api/trust-center/TrustCenter",
) {
  /** Needs `TrustCenterStore`. */
  static readonly layer = Layer.effect(
    TrustCenter,
    Effect.gen(function* () {
      const store = yield* TrustCenterStore;

      const state = Effect.fn("TrustCenter.state")(function* (actor: Actor) {
        return yield* store.state(actor);
      }, dieOnStoreError);

      const claims = Effect.fn("TrustCenter.claims")(function* (
        actor: Actor,
        query: ListClaimsQuery,
      ) {
        return yield* store.claims(actor, query);
      }, dieOnStoreError);

      const content = Effect.fn("TrustCenter.content")(function* (actor: Actor) {
        return yield* store.content(actor);
      }, dieOnStoreError);

      const publish = Effect.fn("TrustCenter.publish")(function* (actor: Actor) {
        const written = yield* store.publish(actor);

        return { revision: written.result, txid: written.txid };
      }, dieOnStoreError);

      const withdraw = Effect.fn("TrustCenter.withdraw")(function* (actor: Actor) {
        return txidOf(yield* store.withdraw(actor));
      }, dieOnStoreError);

      return TrustCenter.of({ state, claims, content, publish, withdraw });
    }),
  );
}
