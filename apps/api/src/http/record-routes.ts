import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Companies } from "../domains/companies/companies.ts";
import { Records } from "../domains/records/records.ts";
import { actor } from "./actor.ts";

/** Companies, contacts, deals and activity: each write answers its txid. */

export const CompaniesHandlers = HttpApiBuilder.group(
  CompApi,
  "companies",
  Effect.fn(function* (handlers) {
    const companies = yield* Companies;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) => companies.create(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => companies.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => companies.remove(who, params.id)),
      )
      .handle("enrich", ({ params }) =>
        Effect.flatMap(actor, (who) => companies.enrich(who, params.id)),
      );
  }),
);

export const ContactsHandlers = HttpApiBuilder.group(
  CompApi,
  "contacts",
  Effect.fn(function* (handlers) {
    const { contacts } = yield* Records;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) =>
          contacts.create(who, payload).pipe(Effect.map(({ txid }) => ({ txid }))),
        ),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => contacts.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => contacts.remove(who, params.id)),
      );
  }),
);

export const DealsHandlers = HttpApiBuilder.group(
  CompApi,
  "deals",
  Effect.fn(function* (handlers) {
    const { deals } = yield* Records;

    return handlers
      .handle("create", ({ payload }) => Effect.flatMap(actor, (who) => deals.create(who, payload)))
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => deals.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => deals.remove(who, params.id)),
      )
      .handle("attachContact", ({ params, payload }) =>
        Effect.flatMap(actor, (who) =>
          deals.attachContact(who, params.id, params.contactId, payload.role),
        ),
      )
      .handle("detachContact", ({ params }) =>
        Effect.flatMap(actor, (who) => deals.detachContact(who, params.id, params.contactId)),
      );
  }),
);

export const ActivitiesHandlers = HttpApiBuilder.group(
  CompApi,
  "activities",
  Effect.fn(function* (handlers) {
    const { activities } = yield* Records;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) => activities.create(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => activities.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => activities.remove(who, params.id)),
      );
  }),
);
