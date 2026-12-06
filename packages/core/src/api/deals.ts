import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  Patchable,
  patchOf,
  recordEndpoints,
  RecordErrors,
  Text,
  TxId,
} from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

export const CreateDeal = Schema.Struct({
  /** `createId("del")`. */
  id: Schema.String,
  name: Schema.String,
  company_id: Schema.String,
  owner_id: Schema.optional(Text),
  stage: Schema.optional(Schema.String),
  amount: Schema.optional(Text),
  currency: Schema.optional(Schema.String),
  expected_close_date: Schema.optional(Text),
});

export const UpdateDeal = Schema.Struct({
  ...patchOf([
    "name",
    "amount",
    "currency",
    "expected_close_date",
    "company_id",
    "owner_id",
    "description",
  ]),
  /** A new stage; the API stamps when it changed and logs a stage change. */
  stage: Schema.optional(Schema.String),
  /** Why a lost or unqualified deal closed; required when moving to one of those stages. */
  closed_reason: Patchable,
  archived: Schema.optional(Schema.Boolean),
});

export class DealsApi extends HttpApiGroup.make("deals")
  .add(...recordEndpoints(CreateDeal, UpdateDeal))
  .add(
    /** Puts a contact on a deal, or changes their role when already on it. */
    HttpApiEndpoint.put("attachContact", "/:id/contacts/:contactId", {
      params: { id: Schema.String, contactId: Schema.String },
      payload: Schema.Struct({ role: Schema.optional(Text) }),
      success: TxId,
      error: RecordErrors,
    }),
    HttpApiEndpoint.delete("detachContact", "/:id/contacts/:contactId", {
      params: { id: Schema.String, contactId: Schema.String },
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/deals") {}
