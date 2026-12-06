import { Schema } from "effect";
import { HttpApiSchema } from "effect/http-api";
import { Forbidden, Invalid, NoActiveWorkspace, NotFound } from "./errors.ts";

// ─── Compliance (spec 11) ─────────────────────────────────────────────────────────────────────
//
// The phase 1 groups. Each needs its handlers in `apps/api` before it joins `CompApi`, so the
// groups are exported on their own until then. Every write runs in `transactWithTxid`, records
// its events in the same transaction and returns the txid. Bodies use the snake_case columns of
// the synced rows; times are ISO strings.

export const ComplianceErrors = [NotFound, NoActiveWorkspace, Invalid, Forbidden];

/** An ISO time, or null to clear it. */
export const Time = Schema.NullOr(Schema.String);

/** A file sent through the API as base64. PDF, PNG, JPEG, CSV or plain text, at most 50 MB. */
export const ComplianceFile = Schema.Struct({
  filename: Schema.String,
  data: Schema.String.check(Schema.isMaxLength(70_000_000)),
});

/** A stored proof or vendor report, streamed back after a membership check. */
export const FileBody = HttpApiSchema.StreamUint8Array({
  contentType: ["application/pdf", "image/png", "image/jpeg", "text/csv", "text/plain"],
});

/** A capture's files and its audit package (ADR 0058). */
export const CaptureFileBody = HttpApiSchema.StreamUint8Array({
  contentType: [
    "application/pdf",
    "image/png",
    "application/json",
    "application/timestamp-reply",
    "application/zip",
  ],
});
