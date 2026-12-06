import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { patchOf, recordEndpoints, RecordErrors, Text } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/**
 * A `company` row exactly as the Electric shape sends it: snake_case table columns, timestamps
 * as Postgres text (`2026-11-26 22:06:00.123+00`).
 */
export const Company = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  name: Schema.String,
  domain: Schema.NullOr(Schema.String),
  owner_id: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type Company = typeof Company.Type;

export const CreateCompany = Schema.Struct({
  /** Made in the browser: `createId("com")` from `@comp/core/ids` (or a UUID from before prefixes). */
  id: Schema.String,
  name: Schema.String,
  domain: Text,
  owner_id: Schema.optional(Text),
});

export const UpdateCompany = Schema.Struct({
  ...patchOf([
    "name",
    "domain",
    "website",
    "phone",
    "email",
    "industry",
    "city",
    "country",
    "employee_count",
    "founded_year",
    "owner_id",
    "description",
    "linkedin_url",
    "twitter_url",
    "github_url",
    "primary_contact_id",
  ]),
  /** True archives the company (hidden from lists), false restores it. */
  archived: Schema.optional(Schema.Boolean),
});

export class CompaniesApi extends HttpApiGroup.make("companies")
  .add(...recordEndpoints(CreateCompany, UpdateCompany))
  .add(
    /**
     * Re-enrich: copies the company's logo again and refreshes its website research, off the
     * request path. `queued` is false when the company has no domain to look up.
     */
    HttpApiEndpoint.post("enrich", "/:id/enrich", {
      params: { id: Schema.String },
      success: Schema.Struct({ queued: Schema.Boolean }),
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/companies") {}
