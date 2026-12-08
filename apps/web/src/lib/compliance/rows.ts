import type { DeviceChecks, PolicyFacts } from "@comp/core/compliance";

/**
 * Compliance rows exactly as Electric syncs them (spec 5.2 and 5.5): snake_case, timestamps as
 * ISO strings, the columns each shape leaves out absent. Type aliases, not interfaces: TanStack
 * DB rows need an implicit index signature.
 */

export type Framework = {
  readonly id: string;
  readonly workspace_id: string;
  /** `catalog` or `custom` (ADR 0067). */
  readonly source: string;
  /** Null for a custom framework. */
  readonly release_id: string | null;
  readonly key: string;
  readonly fdis: readonly string[];
  readonly name: string;
  readonly description: string | null;
  readonly score_unit: string;
  readonly profiles: readonly string[];
  readonly status: string;
  readonly sort: number;
  readonly adopted_by_id: string | null;
  readonly adopted_at: string;
  readonly archived_at: string | null;
};

/** Without `text`, which loads through `GET /api/requirements/:id`. */
export type Requirement = {
  readonly id: string;
  readonly workspace_id: string;
  readonly framework_id: string;
  /** `catalog` or `custom` (ADR 0067). */
  readonly source: string;
  /** Null for a custom requirement. */
  readonly catalog_id: string | null;
  readonly code: string;
  readonly name: string | null;
  readonly parent_code: string | null;
  readonly sort: number;
  readonly mapped: boolean;
  readonly scored: boolean;
  readonly edited_at: string | null;
  /** Set while the requirement is removed; readers of scope and score skip it. */
  readonly removed_at: string | null;
};

export type RequirementControl = {
  readonly workspace_id: string;
  readonly requirement_id: string;
  readonly control_id: string;
  readonly relationship: string;
  readonly strength: number;
  /** `catalog` or `custom` (ADR 0067). */
  readonly source: string;
  readonly edited_at: string | null;
  /** Set while the link is removed; readers of scope and score skip it. */
  readonly removed_at: string | null;
};

/** Without `description` and `question`, which load through `GET /api/controls/:id`. */
export type Control = {
  readonly id: string;
  readonly workspace_id: string;
  /** `catalog` or `custom` (ADR 0067). */
  readonly source: string;
  /** Null for a custom control. */
  readonly release_id: string | null;
  /** The control's code: an SCF id, or a custom control's code. */
  readonly scf_id: string;
  readonly domain_code: string;
  readonly name: string;
  readonly weight: number;
  readonly cadence: string | null;
  readonly edited_at: string | null;
  readonly status: string;
  readonly not_applicable_reason: string | null;
  readonly owner_user_id: string | null;
  readonly notes: string | null;
  readonly in_scope: boolean;
  readonly state: string;
  readonly evidence_status: string;
  readonly evidence_due_at: string | null;
  readonly open_signals: number;
  readonly blocking_signals: number;
  readonly accepted_until: string | null;
  readonly state_changed_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

export type Evidence = {
  readonly id: string;
  readonly workspace_id: string;
  /** `catalog` or `custom` (ADR 0067). */
  readonly source: string;
  readonly code: string;
  readonly name: string;
  readonly frequency: string;
  readonly edited_at: string | null;
  readonly owner_user_id: string | null;
  readonly automation_paused_at: string | null;
  readonly not_applicable_reason: string | null;
  readonly status: string;
  readonly valid_until: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

export type EvidenceControl = {
  readonly workspace_id: string;
  readonly evidence_id: string;
  readonly control_id: string;
};

export type EvidenceProof = {
  readonly id: string;
  readonly workspace_id: string;
  readonly evidence_id: string;
  readonly origin_kind: string;
  readonly origin_key: string;
  readonly source_kind: string | null;
  readonly source_id: string | null;
  readonly summary: string;
  readonly collected_at: string;
  readonly valid_until: string | null;
  readonly revoked_at: string | null;
  readonly revoked_reason: string | null;
  readonly created_by_id: string | null;
  readonly created_at: string;
  /** A browser capture (ADR 0058) whose stamped PDF is the proof's file. */
  readonly capture_id: string | null;
};

export type ControlSignal = {
  readonly id: string;
  readonly workspace_id: string;
  readonly scf_control_id: string;
  readonly source_kind: string;
  readonly source_id: string;
  readonly linked_by: string;
  readonly link_confidence: number | null;
  readonly outcome: string;
  readonly severity: string | null;
  readonly fix_by: string | null;
  readonly risk_acceptance_id: string | null;
  readonly proof_summary: string | null;
  readonly source_version: string;
  readonly observed_at: string;
  readonly updated_at: string;
};

export type Task = {
  readonly id: string;
  readonly workspace_id: string;
  readonly title: string;
  readonly description: string | null;
  readonly status: string;
  readonly priority: string;
  readonly assignee_user_id: string | null;
  readonly due_at: string | null;
  readonly producer: string;
  readonly subject_ref: string | null;
  readonly closes_when: string | null;
  /** A hub task's open records (ADR 0059); `taskItems` reads them. */
  readonly items: unknown;
  readonly words_basis: string | null;
  readonly control_id: string | null;
  readonly evidence_id: string | null;
  readonly risk_id: string | null;
  readonly person_id: string | null;
  readonly vendor_id: string | null;
  readonly policy_id: string | null;
  readonly framework_id: string | null;
  readonly requirement_id: string | null;
  readonly created_by_id: string | null;
  readonly completed_at: string | null;
  readonly completed_by_id: string | null;
  readonly archived_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

export type Person = {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string | null;
  readonly name: string;
  readonly email: string;
  readonly title: string | null;
  readonly department: string | null;
  readonly manager_person_id: string | null;
  readonly employment: string;
  readonly status: string;
  readonly started_at: string | null;
  readonly left_at: string | null;
  readonly source: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
};

/** Without `details` and `file_key`. */
export type PersonCheck = {
  readonly id: string;
  readonly workspace_id: string;
  readonly person_id: string;
  readonly kind: string;
  readonly subject_id: string | null;
  readonly status: string;
  readonly decided_at: string | null;
  readonly valid_until: string | null;
  readonly decided_by_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

export type Policy = {
  readonly template_key?: string | null;
  readonly classification?: string;
  readonly audience?: string;
  readonly id: string;
  readonly workspace_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: string;
  readonly owner_user_id: string | null;
  readonly approver_user_id: string | null;
  readonly review_frequency: string;
  readonly next_review_at: string | null;
  readonly published_version_id: string | null;
  /** The tool facts the published text names (spec 9.4), such as its identity provider. */
  readonly facts: PolicyFacts;
  readonly created_at: string;
  readonly updated_at: string;
};

/** Without `body`, which loads through `GET /api/policies/:id/versions/:versionId`. */
export type PolicyVersion = {
  readonly id: string;
  readonly workspace_id: string;
  readonly policy_id: string;
  readonly revision: number;
  readonly source: string;
  readonly drift_fact: string | null;
  /** The tool facts this version's text names; publishing copies them to the policy. */
  readonly facts: PolicyFacts;
  readonly status: string;
  readonly approved_by_id: string | null;
  readonly published_at: string | null;
  readonly created_by_id: string | null;
  readonly created_at: string;
};

export type PolicyControl = {
  readonly workspace_id: string;
  readonly policy_id: string;
  readonly control_id: string;
  readonly evidence_code: string | null;
};

export type Vendor = {
  readonly id: string;
  readonly workspace_id: string;
  readonly name: string;
  readonly domain: string | null;
  readonly logo: string | null;
  readonly integration: string | null;
  readonly criticality: string;
  readonly status: string;
  readonly owner_user_id: string | null;
  readonly data_shared: readonly string[];
  readonly is_subprocessor: boolean;
  readonly inherent_score: number | null;
  readonly residual_score: number | null;
  readonly review_due_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

/** Without `file_key`, `sha256` and `extracted`. */
export type VendorDocument = {
  readonly id: string;
  readonly workspace_id: string;
  readonly vendor_id: string;
  readonly kind: string;
  readonly period_start: string | null;
  readonly period_end: string | null;
  readonly valid_until: string | null;
  readonly opinion: string | null;
  readonly exception_count: number | null;
  readonly status: string;
  /** ISO 27001: whether the certificate's scope covers the service (`yes`, `no`, `unknown`). */
  readonly scope_covers_service: string | null;
  readonly analyzed_at: string | null;
  readonly created_by_id: string | null;
  readonly created_at: string;
};

export type VendorRequirement = {
  readonly id: string;
  readonly workspace_id: string;
  readonly vendor_id: string;
  readonly vendor_document_id: string;
  readonly text: string;
  readonly status: string;
  readonly decided_by_id: string | null;
  readonly decided_at: string | null;
  readonly created_at: string;
};

export type Risk = {
  readonly id: string;
  readonly workspace_id: string;
  readonly title: string;
  readonly description: string | null;
  readonly scf_risk_id: string | null;
  readonly category: string | null;
  readonly source_kind: string;
  readonly source_id: string | null;
  readonly owner_user_id: string | null;
  readonly inherent_likelihood: number | null;
  readonly inherent_impact: number | null;
  readonly residual_likelihood: number | null;
  readonly residual_impact: number | null;
  readonly treatment: string;
  readonly treatment_note: string | null;
  readonly status: string;
  readonly review_due_at: string | null;
  readonly archived_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

export type RiskControl = {
  readonly workspace_id: string;
  readonly risk_id: string;
  readonly control_id: string;
  readonly source: string;
};

export type RiskAcceptance = {
  readonly id: string;
  readonly workspace_id: string;
  readonly risk_id: string;
  readonly accepted_by_id: string | null;
  readonly note: string | null;
  readonly residual_likelihood: number;
  readonly residual_impact: number;
  readonly expires_at: string;
  readonly revoked_at: string | null;
  readonly revoked_by_id: string | null;
  readonly created_at: string;
};

export type FrameworkScoreDay = {
  readonly workspace_id: string;
  readonly framework_id: string;
  readonly day: string;
  readonly percent: number | null;
  readonly met: number;
  readonly scored: number;
};

/**
 * A source's control link (spec 5.2). A member's removal keeps the row with `removed_at`, so Jev
 * never adds it again.
 */
export type SourceControlLink = {
  readonly workspace_id: string;
  readonly source_kind: string;
  readonly source_id: string;
  readonly scf_control_id: string;
  readonly linked_by: string;
  readonly confidence: number | null;
  readonly evidence_code: string | null;
  readonly removed_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

export type VendorScan = {
  readonly id: string;
  readonly workspace_id: string;
  readonly vendor_id: string;
  readonly connection_id: string | null;
  readonly trigger: string;
  readonly status: string;
  readonly coverage: string | null;
  readonly found: number;
  readonly reopened: number;
  readonly fixed: number;
  readonly leased_until: string | null;
  readonly error_code: string | null;
  readonly error: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
};

/** Without `details` (the Prowler result), which loads through `GET /api/vendor-findings/:id`. */
export type VendorFinding = {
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
  readonly severity: string;
  readonly status: string;
  readonly resolved_by: string | null;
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
};

/** Without `sandbox_id` and `report_file_key` (spec 9.2). */
export type PentestRun = {
  readonly id: string;
  readonly workspace_id: string;
  readonly target: string;
  readonly trigger: string;
  readonly retest_of_finding_id: string | null;
  readonly status: string;
  readonly requested_by_id: string | null;
  readonly current_step: string | null;
  readonly critical: number;
  readonly high: number;
  readonly medium: number;
  readonly low: number;
  readonly info: number;
  readonly leased_until: string | null;
  readonly cancel_requested_at: string | null;
  readonly error_code: string | null;
  readonly error: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  readonly updated_at: string;
};

/**
 * Without `reproduction` and `details`, which load through `GET /api/pentest-findings/:id`. One
 * row per app and fingerprint: a later run that finds it again moves `last_run_id`.
 */
export type PentestFinding = {
  readonly id: string;
  readonly workspace_id: string;
  readonly target: string;
  readonly fingerprint: string;
  readonly first_run_id: string;
  readonly last_run_id: string;
  readonly title: string;
  readonly severity: string;
  readonly status: string;
  readonly resolved_by: string | null;
  readonly resolved_by_run_id: string | null;
  readonly resolved_at: string | null;
  readonly cvss: number | null;
  readonly cwe: string | null;
  readonly endpoint: string | null;
  readonly method: string | null;
  readonly summary: string;
  readonly impact: string | null;
  readonly remediation: string | null;
  readonly risk_id: string | null;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
  readonly created_at: string;
  readonly updated_at: string;
};

/**
 * Without `token_hash`, `previous_token_hash` and `check_details` (spec 9.6). `checks` holds the
 * newest result per check kind; a kind the device was never asked for is absent.
 */
export type Device = {
  readonly id: string;
  readonly workspace_id: string;
  readonly person_id: string;
  readonly device_key: string;
  readonly name: string;
  readonly hostname: string;
  readonly platform: string;
  readonly os_version: string;
  readonly hardware_model: string | null;
  readonly serial_number: string | null;
  readonly agent_version: string | null;
  readonly status: string;
  readonly checks: DeviceChecks;
  readonly last_run_id: string | null;
  readonly last_check_in_at: string | null;
  readonly token_issued_at: string | null;
  readonly previous_token_expires_at: string | null;
  readonly removed_at: string | null;
  readonly removed_by_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

/** One control a framework's trust center may show as met (spec 9.7). */
export type TrustClaim = {
  readonly id: string;
  readonly workspace_id: string;
  readonly framework_id: string;
  readonly control_id: string;
  readonly eligible: boolean;
  readonly reason: string;
  readonly updated_at: string;
};
