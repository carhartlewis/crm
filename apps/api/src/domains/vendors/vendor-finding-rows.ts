import {
  FINDING_RESOLVED_BY,
  FINDING_STATUSES,
  type FindingStatus,
  isOneOf,
  type LinkSourceKind,
  type LINKED_BY,
  SEVERITIES,
  type Severity,
} from "@comp/core/compliance";

/** Vendor findings as the API answers them (spec 9.1.6), and their inputs. */

export interface VendorFindingRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly vendor_id: string;
  readonly connection_id: string | null;
  readonly fingerprint: string;
  readonly provider: string;
  readonly account_key: string;
  readonly region: string;
  readonly check_id: string;
  readonly check_title: string;
  readonly service: string | null;
  readonly resource_id: string;
  readonly resource_kind: string | null;
  readonly severity: Severity;
  readonly status: FindingStatus;
  readonly resolved_by: (typeof FINDING_RESOLVED_BY)[number] | null;
  readonly suppressed: boolean;
  readonly suppression_reason: string | null;
  readonly verified_absent: boolean;
  readonly verified_at: string | null;
  readonly verified_scan_id: string | null;
  readonly fix_applied_at: string | null;
  readonly first_found_at: string;
  readonly last_seen_at: string;
  readonly last_scan_id: string | null;
  readonly risk_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ControlLinkRow {
  readonly scf_control_id: string;
  readonly linked_by: (typeof LINKED_BY)[number];
  readonly confidence: number | null;
  readonly evidence_code: string | null;
  readonly removed_at: string | null;
}

export interface VendorFindingDetailRow extends VendorFindingRow {
  readonly details: unknown;
  readonly links: readonly ControlLinkRow[];
}

export interface FindingFilters {
  readonly vendor_id?: string | undefined;
  readonly severity?: Severity | undefined;
  readonly status?: FindingStatus | undefined;
  /** An SCF control id: the findings linked to it. */
  readonly control?: string | undefined;
}

export interface FindingAcceptanceInput {
  readonly id: string;
  readonly note?: string | null | undefined;
  readonly residual_likelihood: number;
  readonly residual_impact: number;
  readonly expires_at: string;
}

export interface SetFindingStatusInput {
  readonly status: FindingStatus;
  readonly acceptance?: FindingAcceptanceInput | undefined;
}

export interface ControlLinksInput {
  readonly source_kind: LinkSourceKind;
  readonly source_id: string;
  readonly links: readonly {
    readonly scf_control_id: string;
    readonly evidence_code?: string | null | undefined;
  }[];
}

/** Most findings one list returns. */
export const FINDING_LIST_LIMIT = 500;

export const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** A `vendor_finding` row as the ORM reads it. */
export interface FindingModel {
  readonly id: string;
  readonly workspaceId: string;
  readonly vendorId: string;
  readonly connectionId: string | null;
  readonly fingerprint: string;
  readonly provider: string;
  readonly accountKey: string;
  readonly region: string;
  readonly checkId: string;
  readonly checkTitle: string;
  readonly service: string | null;
  readonly resourceId: string;
  readonly resourceKind: string | null;
  readonly severity: string;
  readonly status: string;
  readonly resolvedBy: string | null;
  readonly suppressed: boolean;
  readonly suppressionReason: string | null;
  readonly verifiedAbsent: boolean;
  readonly verifiedAt: Date | null;
  readonly verifiedScanId: string | null;
  readonly fixAppliedAt: Date | null;
  readonly firstFoundAt: Date;
  readonly lastSeenAt: Date;
  readonly lastScanId: string | null;
  readonly riskId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function rowOf(row: FindingModel): VendorFindingRow {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    vendor_id: row.vendorId,
    connection_id: row.connectionId,
    fingerprint: row.fingerprint,
    provider: row.provider,
    account_key: row.accountKey,
    region: row.region,
    check_id: row.checkId,
    check_title: row.checkTitle,
    service: row.service,
    resource_id: row.resourceId,
    resource_kind: row.resourceKind,
    severity: isOneOf(SEVERITIES, row.severity) ? row.severity : "medium",
    status: isOneOf(FINDING_STATUSES, row.status) ? row.status : "open",
    resolved_by:
      row.resolvedBy !== null && isOneOf(FINDING_RESOLVED_BY, row.resolvedBy)
        ? row.resolvedBy
        : null,
    suppressed: row.suppressed,
    suppression_reason: row.suppressionReason,
    verified_absent: row.verifiedAbsent,
    verified_at: iso(row.verifiedAt),
    verified_scan_id: row.verifiedScanId,
    fix_applied_at: iso(row.fixAppliedAt),
    first_found_at: row.firstFoundAt.toISOString(),
    last_seen_at: row.lastSeenAt.toISOString(),
    last_scan_id: row.lastScanId,
    risk_id: row.riskId,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
