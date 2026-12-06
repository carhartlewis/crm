import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type { CreatePersonInput, RecordCheckInput, UpdatePersonInput } from "./people.ts";
import { pgPeopleStore } from "./people-store-pg.ts";

/** The port for people and their checks: each call writes in one transaction. */
export interface PeopleStoreService {
  readonly create: (actor: Actor, input: CreatePersonInput) => WriteCall<void>;
  readonly update: (actor: Actor, id: string, input: UpdatePersonInput) => WriteCall<void>;
  readonly recordCheck: (
    actor: Actor,
    personId: string,
    input: RecordCheckInput,
  ) => WriteCall<void>;
}

export class PeopleStore extends Context.Service<PeopleStore, PeopleStoreService>()(
  "@comp/api/people/PeopleStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    PeopleStore,
    Effect.gen(function* () {
      return pgPeopleStore(yield* ComplianceKit);
    }),
  );
}
