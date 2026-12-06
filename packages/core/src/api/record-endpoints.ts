import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
import { Invalid, NoActiveWorkspace, NotFound } from "./errors.ts";

/** The Postgres transaction id of a write. The client awaits it in the shape before dropping optimistic state. */
export const TxId = Schema.Struct({ txid: Schema.Number });

export const Text = Schema.NullOr(Schema.String);
export const Patchable = Schema.optional(Text);

/**
 * A PATCH body: any of a kind's editable columns (`COMPANY_FIELDS` and friends in
 * `@comp/core/records`), each a string or null. The API normalises and checks every value.
 */
export const patchOf = <const Columns extends readonly string[]>(columns: Columns) =>
  // SAFETY: `fromEntries` gets exactly one `Patchable` entry per column in `columns`.
  Object.fromEntries(columns.map((column) => [column, Patchable])) as {
    readonly [K in Columns[number]]: typeof Patchable;
  };

export const RecordErrors = [NotFound, NoActiveWorkspace, Invalid];

/** Create, patch and delete for one record kind: `POST /`, `PATCH /:id`, `DELETE /:id`. */
export const recordEndpoints = <C extends Schema.Top, U extends Schema.Top>(create: C, update: U) =>
  [
    HttpApiEndpoint.post("create", "/", { payload: create, success: TxId, error: RecordErrors }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: update,
      success: TxId,
      error: RecordErrors,
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: RecordErrors,
    }),
  ] as const;
