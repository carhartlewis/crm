import type { Soc2Profile } from "@comp/compliance/frameworks";
import { AlreadyAdopted } from "@comp/core/api";
import { Context, Effect, Layer } from "effect";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { SupportedInfo } from "./adoption.ts";
import { ComplianceStore } from "./compliance-store.ts";
import { type ComplianceError, txidOf } from "./context.ts";

/**
 * Frameworks (spec 6.6): adopt, restore, archive, order and SOC 2 profiles. Owners and admins
 * only. Adoption copies the framework's requirements, the controls they reach, the requirement
 * links and the evidence items in one transaction, and keeps every member edit.
 */

export type { SupportedInfo } from "./adoption.ts";

type TxIdResult = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface ComplianceService {
  readonly supported: (actor: Actor) => Effect.Effect<readonly SupportedInfo[], ComplianceError>;
  readonly adopt: (
    actor: Actor,
    input: { readonly key: string; readonly profiles?: readonly Soc2Profile[] | undefined },
  ) => Effect.Effect<
    { readonly id: string; readonly txid: number },
    ComplianceError | AlreadyAdopted
  >;
  readonly order: (actor: Actor, ids: readonly string[]) => TxIdResult;
  readonly updateProfiles: (
    actor: Actor,
    id: string,
    profiles: readonly Soc2Profile[],
  ) => TxIdResult;
  readonly archive: (actor: Actor, id: string) => TxIdResult;
}

export class Compliance extends Context.Service<Compliance, ComplianceService>()(
  "@comp/api/compliance/Compliance",
) {
  /** Needs `ComplianceStore`. */
  static readonly layer = Layer.effect(
    Compliance,
    Effect.gen(function* () {
      const store = yield* ComplianceStore;

      const supported = Effect.fn("Compliance.supported")(function* (actor: Actor) {
        return yield* store.supported(actor);
      }, dieOnStoreError);

      const adopt = Effect.fn("Compliance.adopt")(function* (
        actor: Actor,
        input: { readonly key: string; readonly profiles?: readonly Soc2Profile[] | undefined },
      ) {
        const { result, txid } = yield* store.adopt(actor, input);

        if (result.kind === "already") {
          return yield* new AlreadyAdopted({ message: "This framework is adopted already." });
        }

        return { id: result.id, txid };
      }, dieOnStoreError);

      const order = Effect.fn("Compliance.order")(function* (actor: Actor, ids: readonly string[]) {
        return txidOf(yield* store.order(actor, ids));
      }, dieOnStoreError);

      const updateProfiles = Effect.fn("Compliance.updateProfiles")(function* (
        actor: Actor,
        id: string,
        profiles: readonly Soc2Profile[],
      ) {
        return txidOf(yield* store.updateProfiles(actor, id, profiles));
      }, dieOnStoreError);

      const archive = Effect.fn("Compliance.archive")(function* (actor: Actor, id: string) {
        return txidOf(yield* store.archive(actor, id));
      }, dieOnStoreError);

      return Compliance.of({ supported, adopt, order, updateProfiles, archive });
    }),
  );
}
