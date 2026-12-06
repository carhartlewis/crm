import { Schema } from "effect";
import { HttpApiGroup } from "effect/http-api";
import { recordEndpoints } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

export const CreateSavedView = Schema.Struct({
  /** `createId("svw")`. */
  id: Schema.String,
  /** `company`, `contact` or `deal`. */
  entity: Schema.String,
  name: Schema.String,
  /** The list's URL query, without `?`. */
  query: Schema.String,
  shared: Schema.optional(Schema.Boolean),
});

export const UpdateSavedView = Schema.Struct({
  name: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  shared: Schema.optional(Schema.Boolean),
});

/**
 * Saved list views. The caller owns what they create; a shared view is seen and edited by every
 * member, a personal one only by its owner.
 */
export class SavedViewsApi extends HttpApiGroup.make("savedViews")
  .add(...recordEndpoints(CreateSavedView, UpdateSavedView))
  .middleware(Authentication)
  .prefix("/saved-views") {}
