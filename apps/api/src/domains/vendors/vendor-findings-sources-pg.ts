import type {
  AdapterKind,
  LinkSourceReaders,
  SignalAdapter,
  SourceLookup,
  VendorFindingState,
  VendorRequirementState,
} from "@comp/compliance/adapters";
import {
  FINDING_RESOLVED_BY,
  FINDING_STATUSES,
  isOneOf,
  SEVERITIES,
  VENDOR_REQUIREMENT_STATUSES,
} from "@comp/core/compliance";
import type { HubEvent } from "@comp/core/events";
import {
  pentestFindingsOfRisk,
  pentestFindingsOfRun,
  pentestSourceReaders,
} from "../pentests/sources-pg.ts";
import type { DbTx } from "../../platform/txid.ts";

/**
 * How the API reads the Jev link sources of phase 2 (spec 9.1.6, 9.3) into their adapters'
 * state, and the fixed lookups that turn an event into the sources it changes when the event's
 * own ids do not name them (a report's vendor, a scan's findings, an acceptance's findings).
 */

function oneOf<const L extends readonly string[]>(
  set: L,
  value: string | null,
  fallback: L[number],
) {
  return value !== null && isOneOf(set, value) ? value : fallback;
}

/** A finding's state: the row, and the newest acceptance of its risk. */
export async function readFindingState(
  tx: DbTx,
  workspaceId: string,
  id: string,
): Promise<VendorFindingState | null> {
  const row = await tx.orm.public.VendorFinding.where({ workspaceId, id }).first();

  if (!row) return null;

  const acceptance = row.riskId
    ? await tx.orm.public.RiskAcceptance.where({ workspaceId, riskId: row.riskId })
        .orderBy((entry) => entry.createdAt.desc())
        .first()
    : null;

  return {
    finding: {
      id: row.id,
      provider: row.provider,
      accountKey: row.accountKey,
      region: row.region,
      checkId: row.checkId,
      checkTitle: row.checkTitle,
      service: row.service,
      resourceId: row.resourceId,
      resourceKind: row.resourceKind,
      severity: oneOf(SEVERITIES, row.severity, "medium"),
      status: oneOf(FINDING_STATUSES, row.status, "open"),
      resolvedBy:
        row.resolvedBy !== null && isOneOf(FINDING_RESOLVED_BY, row.resolvedBy)
          ? row.resolvedBy
          : null,
      suppressed: row.suppressed,
      verifiedAbsent: row.verifiedAbsent,
      verifiedAt: row.verifiedAt,
      verifiedScanId: row.verifiedScanId,
      fixAppliedAt: row.fixAppliedAt,
      firstFoundAt: row.firstFoundAt,
    },
    acceptance: acceptance
      ? { id: acceptance.id, expiresAt: acceptance.expiresAt, revokedAt: acceptance.revokedAt }
      : null,
  };
}

export async function readRequirementState(
  tx: DbTx,
  workspaceId: string,
  id: string,
): Promise<VendorRequirementState | null> {
  const row = await tx.orm.public.VendorRequirement.where({ workspaceId, id }).first();

  if (!row) return null;

  const vendor = await tx.orm.public.Vendor.where({ workspaceId, id: row.vendorId }).first();

  // An archived vendor's requirements no longer ask anything.
  if (!vendor || vendor.status === "archived") return null;

  return {
    requirement: {
      id: row.id,
      vendorId: row.vendorId,
      vendorDocumentId: row.vendorDocumentId,
      vendorName: vendor.name,
      text: row.text,
      status: oneOf(VENDOR_REQUIREMENT_STATUSES, row.status, "open"),
      decidedById: row.decidedById,
      decidedAt: row.decidedAt,
    },
  };
}

/** The readers of the Jev link sources, for `SignalWriter`, `control-link` and reconcile. */
export const linkSourceReaders: LinkSourceReaders<DbTx> = {
  vendor_finding: {
    sources: async (tx, workspaceId) =>
      (await tx.orm.public.VendorFinding.where({ workspaceId }).select("id").all()).map(
        (row) => row.id,
      ),
    read: readFindingState,
  },
  vendor_requirement: {
    sources: async (tx, workspaceId) =>
      (await tx.orm.public.VendorRequirement.where({ workspaceId }).select("id").all()).map(
        (row) => row.id,
      ),
    read: readRequirementState,
  },
  pentest_finding: pentestSourceReaders.pentest_finding,
};

const ids = (rows: readonly { readonly id: string }[]) => rows.map((row) => row.id);

/** The source ids of one fixed lookup, for an event in a workspace. */
export async function lookupSources(
  tx: DbTx,
  workspaceId: string,
  lookup: SourceLookup,
  event: HubEvent,
): Promise<readonly string[]> {
  switch (lookup) {
    case "document_vendor": {
      const document = await tx.orm.public.VendorDocument.where({
        workspaceId,
        id: event.subjectId,
      })
        .select("vendorId")
        .first();

      return document ? [document.vendorId] : [];
    }

    case "document_requirements":
      return ids(
        await tx.orm.public.VendorRequirement.where({
          workspaceId,
          vendorDocumentId: event.subjectId,
        })
          .select("id")
          .all(),
      );
    case "scan_findings": {
      const scan = await tx.orm.public.VendorScan.where({ workspaceId, id: event.subjectId })
        .select("connectionId")
        .first();

      if (!scan?.connectionId) return [];

      return ids(
        await tx.orm.public.VendorFinding.where({
          workspaceId,
          connectionId: scan.connectionId,
        })
          .select("id")
          .all(),
      );
    }

    case "risk_findings": {
      if (event.type !== "risk.accepted" && event.type !== "risk_acceptance.expired") return [];

      return ids(
        await tx.orm.public.VendorFinding.where({ workspaceId, riskId: event.payload.riskId })
          .select("id")
          .all(),
      );
    }

    case "risk_pentest_findings":
      if (event.type !== "risk.accepted" && event.type !== "risk_acceptance.expired") return [];

      return pentestFindingsOfRisk(tx, workspaceId, event.payload.riskId);
    case "run_pentest_findings":
      return pentestFindingsOfRun(tx, workspaceId, event.subjectId);
  }
}

/**
 * Every source an event changes for one adapter: the ids its `sourcesOf` names, plus the sources
 * its `related` lookup finds. The `signals` listener calls it in place of `sourcesOf`.
 */
export async function sourcesOfEvent(
  tx: DbTx,
  workspaceId: string,
  adapter: Pick<SignalAdapter<AdapterKind, unknown>, "sourcesOf" | "related">,
  event: HubEvent,
): Promise<readonly string[]> {
  const lookup = adapter.related?.[event.type];
  const found = lookup ? await lookupSources(tx, workspaceId, lookup, event) : [];

  return [...new Set([...adapter.sourcesOf(event), ...found])];
}
