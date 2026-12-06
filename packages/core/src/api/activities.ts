import { Schema } from "effect";
import { HttpApiGroup } from "effect/http-api";
import { Patchable, recordEndpoints, Text } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

export const CreateActivity = Schema.Struct({
  /** `createId("act")`. */
  id: Schema.String,
  /** One of `LOGGED_ACTIVITY_TYPES`: note, call, email, meeting or task. */
  type: Schema.String,
  subject: Schema.optional(Text),
  body: Schema.optional(Text),
  /** ISO timestamp; now when left out. */
  occurred_at: Schema.optional(Schema.String),
  due_at: Schema.optional(Text),
  company_id: Schema.optional(Text),
  contact_id: Schema.optional(Text),
  deal_id: Schema.optional(Text),
});

export const UpdateActivity = Schema.Struct({
  subject: Patchable,
  body: Patchable,
  due_at: Patchable,
  /** Tasks: true marks it done now, false reopens it. */
  completed: Schema.optional(Schema.Boolean),
});

export class ActivitiesApi extends HttpApiGroup.make("activities")
  .add(...recordEndpoints(CreateActivity, UpdateActivity))
  .middleware(Authentication)
  .prefix("/activities") {}
