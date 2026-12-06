import { bestReport, type VendorDocumentState } from "@comp/compliance/adapters";
import type { VendorReviewFacts } from "@comp/compliance/tasks";

/**
 * The pure parts of the vendor review or report task (8.4.1, 9.3 step 7): the report facts of a
 * vendor's reports and the trigger of a report event. `vendor-report-tasks-pg.ts` reads the rows.
 */

/** The report facts of the vendor review rule: the latest SOC 2 or ISO report and its use. */
export function reportFacts(
  documents: readonly VendorDocumentState[],
  now: Date,
): VendorReviewFacts["report"] {
  const latest = documents
    .filter(
      (document) =>
        document.validUntil !== null &&
        (document.kind === "soc2_type2" ||
          document.kind === "soc2_type1" ||
          document.kind === "iso27001"),
    )
    .toSorted((a, b) => (b.validUntil?.getTime() ?? 0) - (a.validUntil?.getTime() ?? 0))[0];

  if (!latest?.validUntil) return null;

  const acceptable = bestReport(documents, now);

  return {
    kind: latest.kind,
    validUntil: latest.validUntil,
    acceptableUntil: acceptable?.validUntil ?? null,
  };
}

/** The trigger of a report event for the vendor review rule. */
export const REPORT_TRIGGERS = {
  "vendor_document.expiring": "report_expiring",
  "vendor_document.expired": "report_expired",
  "vendor_document.analyzed": "report_analyzed",
} as const satisfies Readonly<Record<string, VendorReviewFacts["trigger"]>>;
