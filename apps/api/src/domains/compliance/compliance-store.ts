import type { Soc2Profile } from "@comp/compliance/frameworks";
import { Context, Effect, Layer } from "effect";
import type { Actor } from "../records/record-writes.ts";
import type { SupportedInfo } from "./adoption.ts";
import { pgComplianceStore } from "./compliance-store-pg.ts";
import { ComplianceKit } from "./compliance-kit.ts";
import type { StoreCall, WriteCall } from "./context.ts";

/** What adopting a framework did: adopted (or restored) it, or found it adopted already. */
export type Adoption =
  | { readonly kind: "already" }
  | { readonly kind: "adopted"; readonly id: string };

/** The port for frameworks (spec 6.6): each call reads or writes in one transaction. */
export interface ComplianceStoreService {
  readonly supported: (actor: Actor) => StoreCall<readonly SupportedInfo[]>;
  readonly adopt: (
    actor: Actor,
    input: { readonly key: string; readonly profiles?: readonly Soc2Profile[] | undefined },
  ) => WriteCall<Adoption>;
  readonly order: (actor: Actor, ids: readonly string[]) => WriteCall<void>;
  readonly updateProfiles: (
    actor: Actor,
    id: string,
    profiles: readonly Soc2Profile[],
  ) => WriteCall<void>;
  readonly archive: (actor: Actor, id: string) => WriteCall<void>;
}

export class ComplianceStore extends Context.Service<ComplianceStore, ComplianceStoreService>()(
  "@comp/api/compliance/ComplianceStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    ComplianceStore,
    Effect.gen(function* () {
      return pgComplianceStore(yield* ComplianceKit);
    }),
  );
}
