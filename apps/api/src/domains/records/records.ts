/**
 * Contacts, deals and activity written through the API: every write checks the caller's
 * workspace, runs in one transaction and returns its txid (ADR 0012). Companies have their own
 * service (`companies/companies.ts`) over the same store.
 */
import type { Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import type { DuplicateReason } from "@comp/core/records";
import { Context, Effect, Layer } from "effect";
import { makeActivities } from "./activities.ts";
import { makeContacts } from "./contacts.ts";
import { makeDeals } from "./deals.ts";
import type { Raw } from "./record-rules.ts";
import type { Actor, PatchInput, TxId } from "./record-writes.ts";

type Write<E = never> = Effect.Effect<TxId, NoActiveWorkspace | Invalid | E>;

/**
 * What happens when a new contact is already in the workspace: `refuse` fails with a message
 * naming them; `merge` adds nothing, fills the existing contact's empty fields and returns its id.
 */
export type OnDuplicate = "refuse" | "merge";

/** A contact create: the row it wrote, or the one it found already there. */
export interface ContactCreated extends TxId {
  readonly id: string;
  readonly created: boolean;
  /** Why the existing contact is the same person, when `created` is false. */
  readonly duplicate?: DuplicateReason;
  readonly archived?: boolean;
}

export interface ContactsService {
  /** By default a search result merges into a duplicate and anything else is refused. */
  readonly create: (
    actor: Actor,
    input: Raw & { id: string; first_name: string },
    options?: { readonly onDuplicate?: OnDuplicate },
  ) => Effect.Effect<ContactCreated, NoActiveWorkspace | Invalid>;
  readonly update: (actor: Actor, id: string, input: PatchInput) => Write<NotFound>;
  readonly remove: (actor: Actor, id: string) => Write<NotFound>;
}

export interface DealsService {
  readonly create: (
    actor: Actor,
    input: Raw & { id: string; name: string; company_id: string },
  ) => Write;
  readonly update: (actor: Actor, id: string, input: PatchInput) => Write<NotFound>;
  readonly remove: (actor: Actor, id: string) => Write<NotFound>;
  readonly attachContact: (
    actor: Actor,
    dealId: string,
    contactId: string,
    role: string | null | undefined,
  ) => Write<NotFound>;
  readonly detachContact: (actor: Actor, dealId: string, contactId: string) => Write<NotFound>;
}

export interface ActivitiesService {
  readonly create: (actor: Actor, input: Raw & { id: string; type: string }) => Write;
  readonly update: (actor: Actor, id: string, input: PatchInput) => Write<NotFound>;
  readonly remove: (actor: Actor, id: string) => Write<NotFound>;
}

export interface RecordsService {
  readonly contacts: ContactsService;
  readonly deals: DealsService;
  readonly activities: ActivitiesService;
}

export class Records extends Context.Service<Records, RecordsService>()(
  "@comp/api/records/Records",
) {
  /** Needs `RecordStore`, `DealBases` and `RecordEvents`. */
  static readonly layer = Layer.effect(
    Records,
    Effect.gen(function* () {
      return Records.of({
        contacts: yield* makeContacts,
        deals: yield* makeDeals,
        activities: yield* makeActivities,
      });
    }),
  );
}
