import { Schema } from "effect";
import { HttpApiGroup } from "effect/http-api";
import { patchOf, recordEndpoints, Text } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

export const CreateContact = Schema.Struct({
  /** `createId("ctc")`. */
  id: Schema.String,
  first_name: Schema.String,
  last_name: Schema.optional(Text),
  email: Schema.optional(Text),
  phone: Schema.optional(Text),
  title: Schema.optional(Text),
  linkedin_url: Schema.optional(Text),
  company_id: Schema.optional(Text),
  owner_id: Schema.optional(Text),
  /** How the row arrived (`RECORD_SOURCES`); `manual` when left out, `search` from a people search. */
  source: Schema.optional(Schema.String),
});

export const UpdateContact = Schema.Struct({
  ...patchOf([
    "first_name",
    "last_name",
    "title",
    "email",
    "phone",
    "linkedin_url",
    "twitter_url",
    "github_url",
    "seniority",
    "function",
    "company_id",
    "owner_id",
  ]),
  archived: Schema.optional(Schema.Boolean),
});

export class ContactsApi extends HttpApiGroup.make("contacts")
  .add(...recordEndpoints(CreateContact, UpdateContact))
  .middleware(Authentication)
  .prefix("/contacts") {}
