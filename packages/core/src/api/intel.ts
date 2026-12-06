import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { RecordErrors, TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/** A member's decision on a fact the agent proposed for a contact (ADR 0024). */
export const DecideContactFact = Schema.Struct({
  /** `applied` (the contact column already took the value) or `dismissed`. */
  status: Schema.String,
});

/** What the agent learned about records, as members act on it (ADR 0024). */
export class IntelApi extends HttpApiGroup.make("intel")
  .add(
    HttpApiEndpoint.patch("decideFact", "/contact-facts/:id", {
      params: { id: Schema.String },
      payload: DecideContactFact,
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication) {}
