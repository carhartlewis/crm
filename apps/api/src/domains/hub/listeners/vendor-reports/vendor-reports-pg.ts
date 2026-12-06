import { requirementKeyText } from "@comp/compliance/adapters";
import { isOneOf, ScopeCoversService, VENDOR_DOCUMENT_KINDS } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Option, Schema } from "effect";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { type ReportReading, validUntilOf } from "./reading.ts";

/** What `vendor-reports` reads and writes: the report, its requirements and its vendor. */

/** A report as `prepare` reads it, outside the transaction; null when it is gone. */
export const readDocument = (db: Db, workspaceId: string, documentId: string) =>
  storeCall("hub.vendorReports.readDocument", () =>
    db.orm.public.VendorDocument.where({ workspaceId, id: documentId }).first(),
  );

/** A vendor's name; null when the vendor is gone. */
export const vendorName = (db: Db, workspaceId: string, vendorId: string) =>
  storeCall("hub.vendorReports.vendorName", async () => {
    const vendor = await db.orm.public.Vendor.where({ workspaceId, id: vendorId })
      .select("name")
      .first();

    return vendor?.name ?? null;
  });

/** A report that cannot be read: `failed`, with no retry. */
export const markFailed = (tx: DbTx, workspaceId: string, documentId: string, at: Date) =>
  storeCall("hub.vendorReports.markFailed", () =>
    tx.orm.public.VendorDocument.where({ workspaceId, id: documentId }).update({
      status: "failed",
      analyzedAt: at,
    }),
  );

/** The stored reading's `scopeCoversService`, to tell a member's value from the last read's. */
const StoredScope = Schema.Struct({ scopeCoversService: ScopeCoversService });

const decodeStoredScope = Schema.decodeUnknownOption(StoredScope);

/**
 * Writes a reading to its document and requirements: the period, expiry, opinion, exception
 * count and reading, and one `vendor_requirement` per customer requirement (CUEC). A value a
 * member typed stays, and a requirement already there keeps its decision. Returns the document's
 * vendor and kind, or null when the document is gone.
 */
export const writeReading = (
  tx: DbTx,
  workspaceId: string,
  documentId: string,
  reading: ReportReading,
  at: Date,
) =>
  storeCall("hub.vendorReports.writeReading", async () => {
    const document = await tx.orm.public.VendorDocument.where({
      workspaceId,
      id: documentId,
    }).first();

    if (!document) return null;

    const previous = Option.getOrNull(decodeStoredScope(document.extracted));

    // A member's value stays: one that differs from what the last read said.
    const memberScope =
      document.scopeCoversService !== null &&
      document.scopeCoversService !== (previous?.scopeCoversService ?? null);

    const kind = isOneOf(VENDOR_DOCUMENT_KINDS, document.kind) ? document.kind : reading.kind;

    await tx.orm.public.VendorDocument.where({ id: documentId }).update({
      periodStart: reading.auditPeriod.start,
      periodEnd: reading.auditPeriod.end,
      validUntil: validUntilOf(reading),
      opinion: kind === "iso27001" ? null : reading.opinion,
      exceptionCount: reading.exceptions.length,
      scopeCoversService: memberScope ? document.scopeCoversService : reading.scopeCoversService,
      extracted: reading,
      status: "analyzed",
      analyzedAt: at,
    });

    // One requirement per CUEC; a requirement already there keeps its decision.
    const existing = await tx.orm.public.VendorRequirement.where({
      workspaceId,
      vendorDocumentId: documentId,
    })
      .select("text")
      .all();

    const known = new Set(existing.map((row) => requirementKeyText(row.text)));

    for (const text of reading.customerRequirements) {
      const key = requirementKeyText(text);

      if (key === "" || known.has(key)) continue;

      known.add(key);

      // oxlint-disable-next-line no-await-in-loop -- a few rows, in order.
      await tx.orm.public.VendorRequirement.create({
        id: createId(ID_PREFIXES.vendor_requirement),
        workspaceId,
        vendorId: document.vendorId,
        vendorDocumentId: documentId,
        text: text.trim(),
        status: "open",
      });
    }

    return { vendorId: document.vendorId, kind };
  });

/**
 * What a report's risk is made of: the report with exceptions, its vendor and the workspace
 * control of `scfId`; null when the report has no exceptions or its vendor is gone.
 */
export const reportRiskFacts = (tx: DbTx, workspaceId: string, documentId: string, scfId: string) =>
  storeCall("hub.vendorReports.reportRiskFacts", async () => {
    const document = await tx.orm.public.VendorDocument.where({
      workspaceId,
      id: documentId,
    }).first();

    if (!document || !document.exceptionCount || document.exceptionCount <= 0) return null;

    const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: document.vendorId }).first();

    if (!vendor) return null;

    const control = await tx.orm.public.Control.where({ workspaceId, scfId }).select("id").first();

    return {
      document: { id: document.id, kind: document.kind, exceptionCount: document.exceptionCount },
      vendor: { name: vendor.name, ownerUserId: vendor.ownerUserId },
      controlId: control?.id ?? null,
    };
  });
