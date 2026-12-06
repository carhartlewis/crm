import { ReportOpinion, ScopeCoversService, VendorDocumentKind } from "@comp/core/compliance";
import { Option, Schema } from "effect";

/** What the model reads out of a vendor's report (spec 9.3 step 2), and what it means. */

const IsoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

const Line = Schema.String.check(Schema.isMaxLength(2000));

/** What the model reads out of a report (spec 9.3 step 2). Unknown fields are refused. */
export const ReportReading = Schema.Struct({
  kind: VendorDocumentKind,
  auditPeriod: Schema.Struct({ start: Schema.NullOr(IsoDate), end: Schema.NullOr(IsoDate) }),
  opinion: Schema.NullOr(ReportOpinion),
  exceptions: Schema.Array(
    Schema.Struct({
      text: Line,
      criteria: Schema.Array(Schema.String.check(Schema.isMaxLength(40))),
    }),
  ).check(Schema.isMaxLength(200)),
  carveOuts: Schema.Array(Line).check(Schema.isMaxLength(100)),
  certificateExpiry: Schema.NullOr(IsoDate),
  scope: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000))),
  scopeCoversService: ScopeCoversService,
  customerRequirements: Schema.Array(Line).check(Schema.isMaxLength(200)),
});

export type ReportReading = typeof ReportReading.Type;

const decodeReading = Schema.decodeUnknownOption(Schema.fromJsonString(ReportReading));

/** The model's JSON answer as a reading, or null when it does not fit the schema exactly. */
export const readingOf = (json: string) =>
  Option.getOrNull(decodeReading(json, { onExcessProperty: "error" }));

/** The JSON Schema the model must answer with. */
export const READING_JSON_SCHEMA = Schema.toJsonSchemaDocument(ReportReading).schema;

const DAY_MS = 86_400_000;

/** A SOC 2 report is current for a year after its period ends. */
export const REPORT_VALID_DAYS = 365;

const dateOf = (value: string | null) => (value ? new Date(`${value}T00:00:00.000Z`) : null);

/** Until when a report counts: an ISO certificate's expiry, else a year after the period ends. */
export function validUntilOf(reading: ReportReading) {
  const expiry = dateOf(reading.certificateExpiry);

  if (expiry) return expiry;

  const end = dateOf(reading.auditPeriod.end);

  return end ? new Date(end.getTime() + REPORT_VALID_DAYS * DAY_MS) : null;
}

export type PreparedReport =
  | { readonly kind: "read"; readonly documentId: string; readonly reading: ReportReading }
  /** The report cannot be read: the document is `failed`, with no retry. */
  | { readonly kind: "failed"; readonly documentId: string; readonly reason: string }
  | { readonly kind: "gone"; readonly documentId: string };
