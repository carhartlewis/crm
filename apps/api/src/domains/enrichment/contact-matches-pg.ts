/** The workspace's contacts an enrichment search already holds, from Postgres (ADR 0062). */
import { linkedinProfileUrl } from "@comp/core/enrichment";
import { Option, Schema } from "effect";
import { storeCall } from "../../platform/failures.ts";
import type { EnrichmentToolDeps } from "./enrichment-tools.ts";

const MatchRow = Schema.Struct({
  id: Schema.String,
  email: Schema.NullOr(Schema.String),
  linkedin_url: Schema.NullOr(Schema.String),
});

const decodeMatches = Schema.decodeUnknownOption(Schema.Array(MatchRow));

/** Contacts in a workspace with one of these emails or LinkedIn URLs, from Postgres. */
export function pgContactMatches(
  query: (
    sql: string,
    params: readonly (string | readonly string[])[],
  ) => Promise<{ rows: unknown[] }>,
): EnrichmentToolDeps["matches"] {
  return (workspaceId, emails, linkedinUrls) =>
    storeCall("enrichment.contactMatches", async () => {
      const result = await query(
        `SELECT id, email, linkedin_url FROM contact
        WHERE workspace_id = $1 AND archived_at IS NULL
          AND (email = ANY($2::text[]) OR linkedin_url = ANY($3::text[]))`,
        [workspaceId, emails.map((email) => email.toLowerCase()), linkedinUrls],
      );

      return Option.getOrElse(decodeMatches(result.rows), () => []).map((row) => ({
        contactId: row.id,
        email: row.email?.toLowerCase() ?? null,
        linkedinUrl: linkedinProfileUrl(row.linkedin_url),
      }));
    });
}
