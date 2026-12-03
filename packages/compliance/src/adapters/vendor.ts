import type {
  ReportOpinion,
  VendorCriticality,
  VendorDocumentKind,
  VendorStatus,
} from "@comp/core/compliance";
import { REPORT_NOTICE_DAYS, TASK_RULES } from "../tasks.ts";
import {
  iso,
  mediumFail,
  type SignalAdapter,
  type SignalDraft,
  summary,
  voidDraft,
} from "./types.ts";

/**
 * The `vendor` rule adapter (spec 9.3 step 5): one source per vendor. A critical or high vendor
 * needs an acceptable current report; a medium or low one needs its approval and a review date
 * that has not passed. A report's events reach its vendor through a lookup. The adapter also
 * holds the vendor's task rules: its review or report, and the Reconnect rule of its connections.
 */

/** The SCF controls (2026.3) a vendor proves, with the ERL item of each. */
export const VENDOR_CONTROLS = [
  { control: "TPM-15", evidenceCodes: ["E-TPM-03"] },
  { control: "TPM-10", evidenceCodes: ["E-TPM-02"] },
] as const;

export type ScopeCoversService = "yes" | "no" | "unknown";

export interface VendorDocumentState {
  readonly id: string;
  readonly kind: VendorDocumentKind;
  readonly periodStart: Date | null;
  readonly periodEnd: Date | null;
  readonly validUntil: Date | null;
  readonly opinion: ReportOpinion | null;
  /** From the report read, or set by a member on the document. */
  readonly scopeCoversService: ScopeCoversService | null;
}

export interface VendorState {
  readonly vendor: {
    readonly id: string;
    readonly name: string;
    readonly status: VendorStatus;
    readonly criticality: VendorCriticality;
    readonly reviewDueAt: Date | null;
  };
  readonly documents: readonly VendorDocumentState[];
}

/**
 * An acceptable current report (9.3): a SOC 2 report that is still valid with an unqualified
 * opinion, or an ISO 27001 certificate that is still valid and covers the service. Letters,
 * DPAs and other documents never count alone.
 */
export function isAcceptableReport(document: VendorDocumentState, now: Date) {
  const current = document.validUntil !== null && document.validUntil > now;

  switch (document.kind) {
    case "soc2_type2":
    case "soc2_type1":
      return current && document.opinion === "unqualified";
    case "iso27001":
      return current && document.scopeCoversService === "yes";
    default:
      return false;
  }
}

/** The acceptable report that lasts longest, or undefined. */
export function bestReport(documents: readonly VendorDocumentState[], now: Date) {
  return documents
    .filter((document) => isAcceptableReport(document, now))
    .toSorted(
      (a, b) =>
        (b.validUntil?.getTime() ?? 0) - (a.validUntil?.getTime() ?? 0) || a.id.localeCompare(b.id),
    )[0];
}

const earlier = (a: Date | null, b: Date | null) => {
  if (a === null) return b;

  if (b === null) return a;

  return a < b ? a : b;
};

const REPORT_NAMES: Readonly<Record<VendorDocumentKind, string>> = {
  soc2_type2: "SOC 2 Type II report",
  soc2_type1: "SOC 2 Type I report",
  iso27001: "ISO 27001 certificate",
  pentest_letter: "penetration test letter",
  dpa: "DPA",
  other: "document",
};

function pass(
  sourceVersion: string,
  proof: { summary: string; details: Record<string, string | null>; validUntil: Date | null },
) {
  return VENDOR_CONTROLS.map(
    (rule): SignalDraft => ({
      scfControlId: rule.control,
      outcome: "pass",
      severity: null,
      fixBy: null,
      riskAcceptanceId: null,
      evidenceCodes: rule.evidenceCodes,
      proof,
      sourceVersion,
    }),
  );
}

/** The outcome, the first row of the 9.3 table that matches. */
export function vendorSignals(state: VendorState, now: Date): readonly SignalDraft[] {
  const { vendor } = state;
  const fail = (reason: string) => VENDOR_CONTROLS.map((rule) => mediumFail(rule.control, reason));

  if (vendor.status === "archived") return VENDOR_CONTROLS.map((rule) => voidDraft(rule.control));

  if (vendor.status === "in_review") return fail("in_review");

  if (vendor.reviewDueAt !== null && vendor.reviewDueAt <= now) {
    return fail(`review_due:${iso(vendor.reviewDueAt)}`);
  }

  if (vendor.criticality === "critical" || vendor.criticality === "high") {
    const report = bestReport(state.documents, now);

    if (!report) return fail("no_report");

    const validUntil = earlier(report.validUntil, vendor.reviewDueAt);

    return pass(`report:${report.id}:${iso(report.validUntil)}:${iso(vendor.reviewDueAt)}`, {
      summary: summary(`${vendor.name} has a current ${REPORT_NAMES[report.kind]}.`),
      details: {
        vendorId: vendor.id,
        documentId: report.id,
        kind: report.kind,
        periodStart: report.periodStart ? iso(report.periodStart) : null,
        periodEnd: report.periodEnd ? iso(report.periodEnd) : null,
        reviewDueAt: vendor.reviewDueAt ? iso(vendor.reviewDueAt) : null,
      },
      validUntil,
    });
  }

  return pass(`approved:${iso(vendor.reviewDueAt)}`, {
    summary: summary(`${vendor.name} is approved and reviewed.`),
    details: {
      vendorId: vendor.id,
      status: vendor.status,
      reviewDueAt: vendor.reviewDueAt ? iso(vendor.reviewDueAt) : null,
    },
    validUntil: vendor.reviewDueAt,
  });
}

/** The events of a vendor report, whose source is the report's vendor (a lookup). */
const REPORT_EVENTS = [
  "vendor_document.analyzed",
  "vendor_document.expiring",
  "vendor_document.expired",
] as const;

export const vendorAdapter: SignalAdapter<"vendor", VendorState> = {
  kind: "vendor",
  events: [
    "vendor.created",
    "vendor.updated",
    "vendor.archived",
    "vendor.review_due",
    ...REPORT_EVENTS,
  ],
  sourcesOf: (event) =>
    REPORT_EVENTS.some((type) => type === event.type) ? [] : [event.subjectId],
  related: {
    "vendor_document.analyzed": "document_vendor",
    "vendor_document.expiring": "document_vendor",
    "vendor_document.expired": "document_vendor",
  },
  links: { by: "rule", controls: VENDOR_CONTROLS.map((rule) => rule.control) },
  signals: vendorSignals,
  tasks: [TASK_RULES.vendor_review, TASK_RULES.reconnect],
  clock: [
    { table: "vendor", column: "review_due_at", event: "vendor.review_due", offsetsDays: [0] },
    // A report is due 30 days before it expires (9.3 step 7), and expired on the date.
    {
      table: "vendor_document",
      column: "valid_until",
      event: "vendor_document.expiring",
      offsetsDays: [-REPORT_NOTICE_DAYS],
    },
    {
      table: "vendor_document",
      column: "valid_until",
      event: "vendor_document.expired",
      offsetsDays: [0],
    },
  ],
};
