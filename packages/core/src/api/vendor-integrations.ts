import { Schema } from "effect";
import { ScanCoverage, ScanErrorCode, ScanStatus, ScanTrigger } from "../compliance/index.ts";
import { Time } from "./compliance-common.ts";
import { ConnectionsApi } from "./connections.ts";
import { VendorFindingsApi } from "./vendor-findings.ts";
import { ControlLinksApi } from "./control-links.ts";
import { VendorDocumentsApi } from "./vendor-documents.ts";

/** A vendor scan as the shape syncs it. */
export const VendorScanInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  vendor_id: Schema.String,
  connection_id: Schema.NullOr(Schema.String),
  trigger: ScanTrigger,
  status: ScanStatus,
  coverage: Schema.NullOr(ScanCoverage),
  found: Schema.Number,
  reopened: Schema.Number,
  fixed: Schema.Number,
  leased_until: Time,
  error_code: Schema.NullOr(ScanErrorCode),
  error: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  started_at: Time,
  finished_at: Time,
});

export type VendorScanInfo = typeof VendorScanInfo.Type;

/** The vendor integration groups (spec 9.1, 9.3). */
export const VENDOR_INTEGRATION_GROUPS = [
  ConnectionsApi,
  VendorFindingsApi,
  ControlLinksApi,
  VendorDocumentsApi,
] as const;

// Vendor integration shapes (spec 5.5). `CONNECTIONS_SYNC_PATH` (above) syncs the workspace's
// connections and the caller's own personal ones, without `credentials`.

/** A source's control links (vendor findings and vendor requirements). */
export const SOURCE_CONTROL_LINKS_SYNC_PATH = "/api/shapes/source-control-links";

export const VENDOR_SCANS_SYNC_PATH = "/api/shapes/vendor-scans";

/** Without `details`. */
export const VENDOR_FINDINGS_SYNC_PATH = "/api/shapes/vendor-findings";
