import {
  CONTROL_SIGNALS_SYNC_PATH,
  CONTROLS_SYNC_PATH,
  EVIDENCE_CONTROLS_SYNC_PATH,
  EVIDENCE_PROOFS_SYNC_PATH,
  EVIDENCE_SYNC_PATH,
  FRAMEWORKS_SYNC_PATH,
  PEOPLE_SYNC_PATH,
  PERSON_CHECKS_SYNC_PATH,
  POLICIES_SYNC_PATH,
  POLICY_CONTROLS_SYNC_PATH,
  POLICY_VERSIONS_SYNC_PATH,
  REQUIREMENT_CONTROLS_SYNC_PATH,
  REQUIREMENTS_SYNC_PATH,
  TASKS_SYNC_PATH,
} from "@comp/core/api";
import type { SyncSpec } from "./electric-proxy.ts";
import { VENDOR_SYNCED } from "./vendor-shapes.ts";

/** A synced compliance table: one workspace's rows (spec 5.5). */
export interface SyncedTable {
  /** The proxy path, a `*_SYNC_PATH` of `@comp/core/api`. */
  readonly path: `/api/shapes/${string}`;
  readonly table: string;
  /** The columns that reach the browser; every column when absent. */
  readonly columns?: readonly string[];
}

/**
 * The synced compliance tables, by proxy path. Each is one workspace's rows of one table. Where a table
 * holds long text, files or the hub's working data, the column list leaves it out, so it never
 * reaches a browser: requirement `text`, control `description` and `question`, evidence
 * `description`, proof `details` and `file_key`, signal `proof_details`, check `details` and
 * `file_key`, version `body`, report `file_key`, `sha256` and `extracted`, finding `details`
 * (the Prowler result), pentest run `sandbox_id` and `report_file_key`, pentest finding
 * `reproduction` and `details`, and device `token_hash`, `previous_token_hash` and
 * `check_details`. `connection` syncs through `connectionsSync`. The catalog (`scf_*`),
 * `hub_delivery`, `hub_listener_state`, `policy_drift`, `trust_center` and `workflow_event`
 * never sync.
 */
const PROGRAM_SYNCED: readonly SyncedTable[] = [
  { path: FRAMEWORKS_SYNC_PATH, table: "framework" },
  {
    path: REQUIREMENTS_SYNC_PATH,
    table: "requirement",
    columns: [
      "id",
      "workspace_id",
      "framework_id",
      "source",
      "catalog_id",
      "code",
      "name",
      "parent_code",
      "sort",
      "mapped",
      "scored",
      "edited_at",
      "removed_at",
    ],
  },
  { path: REQUIREMENT_CONTROLS_SYNC_PATH, table: "requirement_control" },
  {
    path: CONTROLS_SYNC_PATH,
    table: "control",
    columns: [
      "id",
      "workspace_id",
      "source",
      "release_id",
      "scf_id",
      "domain_code",
      "name",
      "weight",
      "cadence",
      "edited_at",
      "status",
      "not_applicable_reason",
      "owner_user_id",
      "notes",
      "in_scope",
      "state",
      "evidence_status",
      "evidence_due_at",
      "open_signals",
      "blocking_signals",
      "accepted_until",
      "state_changed_at",
      "created_at",
      "updated_at",
    ],
  },
  {
    path: EVIDENCE_SYNC_PATH,
    table: "evidence",
    columns: [
      "id",
      "workspace_id",
      "source",
      "code",
      "name",
      "frequency",
      "edited_at",
      "owner_user_id",
      "automation_paused_at",
      "not_applicable_reason",
      "status",
      "valid_until",
      "created_at",
      "updated_at",
    ],
  },
  { path: EVIDENCE_CONTROLS_SYNC_PATH, table: "evidence_control" },
  {
    path: EVIDENCE_PROOFS_SYNC_PATH,
    table: "evidence_proof",
    columns: [
      "id",
      "workspace_id",
      "evidence_id",
      "origin_kind",
      "origin_key",
      "source_kind",
      "source_id",
      "summary",
      "collected_at",
      "valid_until",
      "revoked_at",
      "revoked_reason",
      "created_by_id",
      "created_at",
      // A browser capture (ADR 0058); the capture itself loads through the API.
      "capture_id",
    ],
  },
  {
    path: CONTROL_SIGNALS_SYNC_PATH,
    table: "control_signal",
    columns: [
      "id",
      "workspace_id",
      "scf_control_id",
      "source_kind",
      "source_id",
      "linked_by",
      "link_confidence",
      "outcome",
      "severity",
      "fix_by",
      "risk_acceptance_id",
      "proof_summary",
      "source_version",
      "observed_at",
      "updated_at",
    ],
  },
  { path: TASKS_SYNC_PATH, table: "task" },
  { path: PEOPLE_SYNC_PATH, table: "person" },
  {
    path: PERSON_CHECKS_SYNC_PATH,
    table: "person_check",
    columns: [
      "id",
      "workspace_id",
      "person_id",
      "kind",
      "subject_id",
      "status",
      "decided_at",
      "valid_until",
      "decided_by_id",
      "created_at",
      "updated_at",
    ],
  },
  { path: POLICIES_SYNC_PATH, table: "policy" },
  {
    path: POLICY_VERSIONS_SYNC_PATH,
    table: "policy_version",
    columns: [
      "id",
      "workspace_id",
      "policy_id",
      "revision",
      "source",
      "drift_fact",
      "facts",
      "status",
      "approved_by_id",
      "published_at",
      "created_by_id",
      "created_at",
    ],
  },
  { path: POLICY_CONTROLS_SYNC_PATH, table: "policy_control" },
];

/** Every synced compliance table: the program's, then vendors, risks, pentests and devices. */
export const COMPLIANCE_SYNCED: readonly SyncedTable[] = [...PROGRAM_SYNCED, ...VENDOR_SYNCED];

/** A compliance shape for one workspace. The workspace id is bound as a parameter. */
export function complianceSync(entry: SyncedTable, workspaceId: string): SyncSpec {
  const spec: SyncSpec = { table: entry.table, where: "workspace_id = $1", params: [workspaceId] };

  if (entry.columns) spec.columns = entry.columns;

  return spec;
}
