// Electric shapes of the compliance tables (spec 5.5). Each takes `?workspace=<active workspace
// id>` plus Electric's protocol params, as the CRM shapes do. Text that a shape leaves out loads
// through the API: `GET /api/controls/:id`, `GET /api/requirements/:id` and
// `GET /api/policies/:id/versions/:versionId`.

export const FRAMEWORKS_SYNC_PATH = "/api/shapes/frameworks";

/** Without `text`. */
export const REQUIREMENTS_SYNC_PATH = "/api/shapes/requirements";

export const REQUIREMENT_CONTROLS_SYNC_PATH = "/api/shapes/requirement-controls";

/** Without `description` and `question`. */
export const CONTROLS_SYNC_PATH = "/api/shapes/controls";

/** Without `description`. */
export const EVIDENCE_SYNC_PATH = "/api/shapes/evidence";

/** Which controls each evidence item serves. */
export const EVIDENCE_CONTROLS_SYNC_PATH = "/api/shapes/evidence-controls";

/** Without `details` and `file_key`. */
export const EVIDENCE_PROOFS_SYNC_PATH = "/api/shapes/evidence-proofs";

/** Without `proof_details`. */
export const CONTROL_SIGNALS_SYNC_PATH = "/api/shapes/control-signals";

export const TASKS_SYNC_PATH = "/api/shapes/tasks";

export const PEOPLE_SYNC_PATH = "/api/shapes/people";

/** Without `details` and `file_key`. */
export const PERSON_CHECKS_SYNC_PATH = "/api/shapes/person-checks";

export const POLICIES_SYNC_PATH = "/api/shapes/policies";

/** Without `body`. */
export const POLICY_WORKING_COPY_SYNC_PATH = "/api/shapes/policy-working-copy";
export const POLICY_VERSIONS_SYNC_PATH = "/api/shapes/policy-versions";

/** Which controls each policy proves. */
export const POLICY_CONTROLS_SYNC_PATH = "/api/shapes/policy-controls";

export const VENDORS_SYNC_PATH = "/api/shapes/vendors";

/** Without `file_key`, `sha256` and `extracted`. */
export const VENDOR_DOCUMENTS_SYNC_PATH = "/api/shapes/vendor-documents";

export const VENDOR_REQUIREMENTS_SYNC_PATH = "/api/shapes/vendor-requirements";

export const RISKS_SYNC_PATH = "/api/shapes/risks";

export const RISK_CONTROLS_SYNC_PATH = "/api/shapes/risk-controls";

export const RISK_ACCEPTANCES_SYNC_PATH = "/api/shapes/risk-acceptances";

export const FRAMEWORK_SCORE_DAYS_SYNC_PATH = "/api/shapes/framework-score-days";

// Phase 4 shapes (spec 5.5).

/** Without `token_hash`, `previous_token_hash` and `check_details`. */
export const DEVICES_SYNC_PATH = "/api/shapes/devices";

export const TRUST_CLAIMS_SYNC_PATH = "/api/shapes/trust-claims";
