import {
  type Employment,
  type PersonCheckKind,
  type PersonCheckStatus,
  type PersonStatus,
} from "@comp/core/compliance";
import { PERSON_FIELDS } from "@comp/core/records";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, requiredValue, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import { PeopleStore } from "./people-store.ts";

/**
 * People and their checks (spec 4.5, 9.5, 12). Any member adds and edits people and records
 * checks; owners and admins archive. A person is found by email, which is stored lower case. A
 * check is one row per person, kind and subject: recording it again updates it.
 */

export interface CreatePersonInput {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly title?: string | null | undefined;
  readonly department?: string | null | undefined;
  readonly manager_person_id?: string | null | undefined;
  readonly employment?: Employment | undefined;
  readonly status?: PersonStatus | undefined;
  readonly started_at?: string | null | undefined;
}

export interface UpdatePersonInput {
  readonly name?: string | undefined;
  readonly email?: string | undefined;
  readonly title?: string | null | undefined;
  readonly department?: string | null | undefined;
  readonly manager_person_id?: string | null | undefined;
  readonly employment?: Employment | undefined;
  readonly status?: PersonStatus | undefined;
  readonly started_at?: string | null | undefined;
  readonly left_at?: string | null | undefined;
  readonly archived?: boolean | undefined;
}

export interface RecordCheckInput {
  readonly id: string;
  readonly kind: PersonCheckKind;
  readonly subject_id?: string | null | undefined;
  readonly status: PersonCheckStatus;
  readonly decided_at?: string | null | undefined;
  readonly valid_until?: string | null | undefined;
  readonly file?: { readonly filename: string; readonly data: string } | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface PeopleService {
  readonly create: (actor: Actor, input: CreatePersonInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdatePersonInput) => Written;
  readonly recordCheck: (actor: Actor, personId: string, input: RecordCheckInput) => Written;
}

/** A person's email, lower case, or a refusal. */
export function personEmail(value: string) {
  return requiredValue(PERSON_FIELDS.email, value);
}

export class People extends Context.Service<People, PeopleService>()("@comp/api/people/People") {
  /** Needs `PeopleStore`. */
  static readonly layer = Layer.effect(
    People,
    Effect.gen(function* () {
      const store = yield* PeopleStore;

      const create = Effect.fn("People.create")(function* (actor: Actor, input: CreatePersonInput) {
        return txidOf(yield* store.create(actor, input));
      }, dieOnStoreError);

      const update = Effect.fn("People.update")(function* (
        actor: Actor,
        id: string,
        input: UpdatePersonInput,
      ) {
        return txidOf(yield* store.update(actor, id, input));
      }, dieOnStoreError);

      const recordCheck = Effect.fn("People.recordCheck")(function* (
        actor: Actor,
        personId: string,
        input: RecordCheckInput,
      ) {
        return txidOf(yield* store.recordCheck(actor, personId, input));
      }, dieOnStoreError);

      return People.of({ create, update, recordCheck });
    }),
  );
}
