import { bestReport, type VendorDocumentState } from "@comp/compliance/adapters";
import { planVendorReview, type TaskOp, type VendorReviewFacts } from "@comp/compliance/tasks";
import {
  isOneOf,
  REPORT_OPINIONS,
  SCOPE_COVERS_SERVICE,
  VENDOR_DOCUMENT_KINDS,
  VENDOR_STATUSES,
} from "@comp/core/compliance";
import { workspaceOwner } from "./compliance/context.ts";
import type { DbTx } from "./txid.ts";

/**
 * The vendor review or report task (8.4.1, 9.3 step 7) over current rows, for the `tasks`
 * listener: one task per vendor for its review date or its SOC 2 report or ISO certificate.
 */

/** A vendor's reports as its adapter reads them. */
async function documentsOf(tx: DbTx, workspaceId: string, vendorId: string) {
  const rows = await tx.orm.public.VendorDocument.where({ workspaceId, vendorId }).all();

  return rows.flatMap((row): VendorDocumentState[] =>
    isOneOf(VENDOR_DOCUMENT_KINDS, row.kind)
      ? [
          {
            id: row.id,
            kind: row.kind,
            periodStart: row.periodStart ? new Date(row.periodStart) : null,
            periodEnd: row.periodEnd ? new Date(row.periodEnd) : null,
            validUntil: row.validUntil,
            opinion:
              row.opinion !== null && isOneOf(REPORT_OPINIONS, row.opinion) ? row.opinion : null,
            scopeCoversService:
              row.scopeCoversService !== null &&
              isOneOf(SCOPE_COVERS_SERVICE, row.scopeCoversService)
                ? row.scopeCoversService
                : null,
          },
        ]
      : [],
  );
}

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

/**
 * The vendor review rule for one vendor (8.4.1, 9.3 step 7), with its reports. The `tasks`
 * listener calls it for `vendor.*` and, through the report's vendor, `vendor_document.*`.
 */
export async function vendorReviewTaskOps(
  tx: DbTx,
  workspaceId: string,
  now: Date,
  vendorId: string,
  trigger: VendorReviewFacts["trigger"],
): Promise<readonly TaskOp[]> {
  const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: vendorId }).first();

  if (!vendor) return [];

  return planVendorReview(
    {
      trigger,
      vendor: {
        id: vendor.id,
        name: vendor.name,
        status: isOneOf(VENDOR_STATUSES, vendor.status) ? vendor.status : "in_review",
        ownerUserId: vendor.ownerUserId,
        reviewDueAt: vendor.reviewDueAt,
      },
      report: reportFacts(await documentsOf(tx, workspaceId, vendorId), now),
      workspaceOwnerUserId: await workspaceOwner(tx, workspaceId),
    },
    now,
  );
}

/** The trigger of a report event for the vendor review rule. */
export const REPORT_TRIGGERS = {
  "vendor_document.expiring": "report_expiring",
  "vendor_document.expired": "report_expired",
  "vendor_document.analyzed": "report_analyzed",
} as const satisfies Readonly<Record<string, VendorReviewFacts["trigger"]>>;

/** The vendor review rule for a report event: through the report's vendor. */
export async function reportTaskOps(
  tx: DbTx,
  workspaceId: string,
  now: Date,
  documentId: string,
  type: keyof typeof REPORT_TRIGGERS,
) {
  const document = await tx.orm.public.VendorDocument.where({ workspaceId, id: documentId })
    .select("vendorId")
    .first();

  if (!document) return { vendorId: null, ops: [] };

  return {
    vendorId: document.vendorId,
    ops: await vendorReviewTaskOps(tx, workspaceId, now, document.vendorId, REPORT_TRIGGERS[type]),
  };
}
