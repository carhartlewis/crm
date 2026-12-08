import { Schema } from "effect";

/**
 * The fixed value sets of the compliance tables (spec 5.2). Columns hold them as `text` (ADR
 * 0023), so these lists are the rules: the API checks writes against them, the event catalog
 * names them in payloads, and the web app labels them. Client-safe.
 */

const literals = <const L extends readonly string[]>(values: L) => ({
  values,
  schema: Schema.Literals(values),
});

export const FRAMEWORK_STATUSES = ["active", "archived"] as const;
export const FrameworkStatus = Schema.Literals(FRAMEWORK_STATUSES);

export type FrameworkStatus = typeof FrameworkStatus.Type;

/**
 * SOC 2 trust services criteria a workspace can put in scope. Security is always on. The order
 * matters: processing integrity (`PI1`) is tested before privacy (`P`), as both start with `P`.
 */
export const SOC2_PROFILES = [
  "security",
  "availability",
  "confidentiality",
  "processing_integrity",
  "privacy",
] as const;

export const Soc2Profile = Schema.Literals(SOC2_PROFILES);

export type Soc2Profile = typeof Soc2Profile.Type;

/** How a framework's score counts its requirements (spec 7.3). */
export const SCORE_UNITS = ["leaf", "criterion"] as const;
export const ScoreUnit = Schema.Literals(SCORE_UNITS);

export type ScoreUnit = typeof ScoreUnit.Type;

/** STRM relations between a requirement and an SCF control (No Relationship is not a link). */
export const RELATIONSHIPS = ["equal", "subset_of", "intersects_with"] as const;
export const Relationship = Schema.Literals(RELATIONSHIPS);

export type Relationship = typeof Relationship.Type;

/**
 * Where a framework, requirement, requirement link, control or evidence item comes from (ADR
 * 0067): `catalog` rows come from the SCF catalog through adoption, `custom` rows from a member or
 * the agent.
 */
export const SOURCES = ["catalog", "custom"] as const;
export const Source = Schema.Literals(SOURCES);

export type Source = typeof Source.Type;

/** A custom link's relationship and strength when the caller names none (ADR 0067). */
export const CUSTOM_LINK_DEFAULTS = { relationship: "equal", strength: 10 } as const;

/** A custom control's weight when the caller names none. */
export const CUSTOM_CONTROL_WEIGHT = 5;

/** A custom control's domain when the caller names no SCF domain. */
export const CUSTOM_DOMAIN = "CUSTOM";

/** How often a control is checked, as the SCF catalog names it; a control may have none. */
export const CONTROL_CADENCES = ["annual", "semi_annual", "quarterly"] as const;
export const ControlCadence = Schema.Literals(CONTROL_CADENCES);

export type ControlCadence = typeof ControlCadence.Type;

/** An SCF control id, such as `IAC-02` or `GOV-04.2`. */
export const SCF_CONTROL_ID = /^[A-Z]{3,4}-[0-9]{2}(?:\.[0-9]+)*$/;

/** What a custom control's code may hold: 2 to 32 capitals, digits, `.`, `_` or `-`. */
export const CUSTOM_CONTROL_CODE = /^[A-Z0-9][A-Z0-9._-]{1,31}$/;

/**
 * Whether a code can name a custom control: it fits `CUSTOM_CONTROL_CODE` and never has the shape
 * of an SCF id, so a later catalog release cannot take it. The service also checks that no release
 * has it as an SCF id.
 */
export function isCustomControlCode(code: string) {
  return CUSTOM_CONTROL_CODE.test(code) && !SCF_CONTROL_ID.test(code);
}

const GENERATED_CONTROL_CODE = /^CUSTOM-([1-9][0-9]*)$/;

/** The next generated custom control code, `CUSTOM-<n>`, after the codes a workspace holds. */
export function nextCustomControlCode(taken: Iterable<string>) {
  let last = 0;

  for (const code of taken) {
    const match = GENERATED_CONTROL_CODE.exec(code);

    if (match?.[1]) last = Math.max(last, Number(match[1]));
  }

  return `CUSTOM-${last + 1}`;
}

/** A custom framework's key: `custom-` and a slug of its name (ADR 0067). */
export const CUSTOM_FRAMEWORK_KEY = /^custom-[a-z0-9]+(?:-[a-z0-9]+)*$/;

const SLUG_LENGTH = 48;

/** A lowercase slug of a name, of at most 48 characters; `framework` when nothing is left. */
function slugOf(name: string) {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_LENGTH)
    .replace(/-+$/, "");

  return slug || "framework";
}

/**
 * A new custom framework's key: `custom-<slug of its name>`, with `-2`, `-3` … when a key the
 * workspace holds has it. It fits the event key pattern, never collides with a catalog key, and
 * never changes after creation.
 */
export function customFrameworkKey(name: string, taken: Iterable<string>) {
  const keys = new Set(taken);
  const base = `custom-${slugOf(name)}`;

  if (!keys.has(base)) return base;

  let n = 2;

  while (keys.has(`${base}-${n}`)) n += 1;

  return `${base}-${n}`;
}

/** A custom evidence item's code: `E-<domain>-C<n>`, which no ERL code has. */
export const CUSTOM_EVIDENCE_CODE = /^E-([A-Z]+)-C([1-9][0-9]*)$/;

/**
 * The next custom evidence code for a domain, such as `E-IAC-C1`, after the codes a workspace
 * holds. The domain is that of the item's first control.
 */
export function customEvidenceCode(domain: string, taken: Iterable<string>) {
  let last = 0;

  for (const code of taken) {
    const match = CUSTOM_EVIDENCE_CODE.exec(code);

    if (match?.[1] === domain && match[2]) last = Math.max(last, Number(match[2]));
  }

  return `E-${domain}-C${last + 1}`;
}

/** What a member says about a control. */
export const CONTROL_STATUSES = [
  "not_started",
  "in_progress",
  "implemented",
  "inherited",
  "not_applicable",
] as const;

export const ControlStatus = Schema.Literals(CONTROL_STATUSES);

export type ControlStatus = typeof ControlStatus.Type;

/** The hub's derived control state (spec 7.0). */
export const CONTROL_STATES = [
  "passing",
  "failing",
  "incomplete",
  "accepted",
  "not_applicable",
] as const;

export const ControlState = Schema.Literals(CONTROL_STATES);

export type ControlState = typeof ControlState.Type;

/** A control's evidence, over its applicable items (spec 7.0). */
export const CONTROL_EVIDENCE_STATUSES = ["current", "due_soon", "incomplete", "none"] as const;
export const ControlEvidenceStatus = Schema.Literals(CONTROL_EVIDENCE_STATUSES);

export type ControlEvidenceStatus = typeof ControlEvidenceStatus.Type;

/** One evidence item's status (spec 7.0). */
export const EVIDENCE_STATUSES = ["current", "due_soon", "expired", "none"] as const;
export const EvidenceStatus = Schema.Literals(EVIDENCE_STATUSES);

export type EvidenceStatus = typeof EvidenceStatus.Type;

export const EVIDENCE_FREQUENCIES = [
  "once",
  "monthly",
  "quarterly",
  "semi_annual",
  "yearly",
] as const;

export const EvidenceFrequency = Schema.Literals(EVIDENCE_FREQUENCIES);

export type EvidenceFrequency = typeof EvidenceFrequency.Type;

/** Who added a proof. */
export const PROOF_ORIGINS = ["member", "signal", "workflow", "agent", "system"] as const;
export const ProofOrigin = Schema.Literals(PROOF_ORIGINS);

export type ProofOrigin = typeof ProofOrigin.Type;

export const SIGNAL_OUTCOMES = ["pass", "fail", "accepted", "void"] as const;
export const SignalOutcome = Schema.Literals(SIGNAL_OUTCOMES);

export type SignalOutcome = typeof SignalOutcome.Type;

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export const Severity = Schema.Literals(SEVERITIES);

export type Severity = typeof Severity.Type;

/**
 * The kinds of source that produce signals, one per signal adapter (spec 8.10). Only the kinds
 * whose module has landed: a module adds its kind with its adapter.
 */
export const SOURCE_KINDS = [
  "workforce",
  "policy",
  "vendor",
  "vendor_finding",
  "vendor_requirement",
  "risk_register",
  "risk_acceptance",
  "pentest_run",
  "pentest_finding",
  "device",
] as const;

export const SourceKind = Schema.Literals(SOURCE_KINDS);

export type SourceKind = typeof SourceKind.Type;

/**
 * The source kinds whose control links Jev picks, kept in `source_control_link` (spec 5.2), each
 * named after its table. Members edit these links through `PATCH /api/control-links`.
 */
export const LINK_SOURCE_KINDS = [
  "vendor_finding",
  "vendor_requirement",
  "pentest_finding",
] as const;

export const LinkSourceKind = Schema.Literals(LINK_SOURCE_KINDS);

export type LinkSourceKind = typeof LinkSourceKind.Type;

export const LINKED_BY = ["jev", "rule", "member"] as const;
export const LinkedBy = Schema.Literals(LINKED_BY);

export type LinkedBy = typeof LinkedBy.Type;

export const TASK_STATUSES = ["open", "in_progress", "done", "canceled"] as const;
export const TaskStatus = Schema.Literals(TASK_STATUSES);

export type TaskStatus = typeof TaskStatus.Type;

export const TASK_PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export const TaskPriority = Schema.Literals(TASK_PRIORITIES);

export type TaskPriority = typeof TaskPriority.Type;

/** Who made a task: `member`, `agent`, `workflow`, or `hub:<listener>` (a hub task). */
export const TaskProducer = Schema.String.check(
  Schema.isPattern(/^(?:member|agent|workflow|hub:[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/),
);

export type TaskProducer = typeof TaskProducer.Type;

/** Whether a task is a hub task, which members can reassign but never complete or archive. */
export function isHubProducer(producer: string) {
  return producer.startsWith("hub:");
}

export const EMPLOYMENTS = ["employee", "contractor"] as const;
export const Employment = Schema.Literals(EMPLOYMENTS);

export type Employment = typeof Employment.Type;

export const PERSON_STATUSES = ["joining", "active", "leaving", "left"] as const;
export const PersonStatus = Schema.Literals(PERSON_STATUSES);

export type PersonStatus = typeof PersonStatus.Type;

/** How a person row arrived. */
export const PERSON_SOURCES = ["manual", "member", "directory"] as const;
export const PersonSource = Schema.Literals(PERSON_SOURCES);

export type PersonSource = typeof PersonSource.Type;

export const PERSON_CHECK_KINDS = [
  "background_check",
  "policy_acknowledgement",
  "security_awareness",
  "departure",
  "device",
] as const;

export const PersonCheckKind = Schema.Literals(PERSON_CHECK_KINDS);

export type PersonCheckKind = typeof PersonCheckKind.Type;

export const PERSON_CHECK_STATUSES = ["pending", "passed", "failed", "exempt", "expired"] as const;
export const PersonCheckStatus = Schema.Literals(PERSON_CHECK_STATUSES);

export type PersonCheckStatus = typeof PersonCheckStatus.Type;

export const POLICY_STATUSES = ["draft", "in_review", "published", "archived"] as const;
export const PolicyStatus = Schema.Literals(POLICY_STATUSES);

export type PolicyStatus = typeof PolicyStatus.Type;

export const POLICY_VERSION_STATUSES = [
  "draft",
  "approved",
  "published",
  "declined",
  "superseded",
] as const;

export const PolicyVersionStatus = Schema.Literals(POLICY_VERSION_STATUSES);

export type PolicyVersionStatus = typeof PolicyVersionStatus.Type;

/** Who wrote a policy version. */
export const POLICY_VERSION_SOURCES = ["member", "agent", "drift"] as const;
export const PolicyVersionSource = Schema.Literals(POLICY_VERSION_SOURCES);

export type PolicyVersionSource = typeof PolicyVersionSource.Type;

export const REVIEW_FREQUENCIES = ["quarterly", "semi_annual", "yearly"] as const;
export const ReviewFrequency = Schema.Literals(REVIEW_FREQUENCIES);

export type ReviewFrequency = typeof ReviewFrequency.Type;

export const VENDOR_CRITICALITIES = ["critical", "high", "medium", "low"] as const;
export const VendorCriticality = Schema.Literals(VENDOR_CRITICALITIES);

export type VendorCriticality = typeof VendorCriticality.Type;

export const VENDOR_STATUSES = ["in_review", "approved", "active", "archived"] as const;
export const VendorStatus = Schema.Literals(VENDOR_STATUSES);

export type VendorStatus = typeof VendorStatus.Type;

export const VENDOR_DOCUMENT_KINDS = [
  "soc2_type2",
  "soc2_type1",
  "iso27001",
  "pentest_letter",
  "dpa",
  "other",
] as const;

export const VendorDocumentKind = Schema.Literals(VENDOR_DOCUMENT_KINDS);

export type VendorDocumentKind = typeof VendorDocumentKind.Type;

export const VENDOR_DOCUMENT_STATUSES = ["uploaded", "analyzing", "analyzed", "failed"] as const;
export const VendorDocumentStatus = Schema.Literals(VENDOR_DOCUMENT_STATUSES);

export type VendorDocumentStatus = typeof VendorDocumentStatus.Type;

export const REPORT_OPINIONS = ["unqualified", "qualified", "adverse"] as const;
export const ReportOpinion = Schema.Literals(REPORT_OPINIONS);

export type ReportOpinion = typeof ReportOpinion.Type;

export const VENDOR_REQUIREMENT_STATUSES = ["open", "met", "not_applicable"] as const;
export const VendorRequirementStatus = Schema.Literals(VENDOR_REQUIREMENT_STATUSES);

export type VendorRequirementStatus = typeof VendorRequirementStatus.Type;

/** A vendor report's `scopeCoversService`: whether an ISO certificate covers the vendor's service. */
export const SCOPE_COVERS_SERVICE = ["yes", "no", "unknown"] as const;
export const ScopeCoversService = Schema.Literals(SCOPE_COVERS_SERVICE);

export type ScopeCoversService = typeof ScopeCoversService.Type;

// ─── Connections, scans and findings (phase 2, spec 9.1) ────────────────────────────────────

export const CONNECTION_STATUSES = ["active", "needs_reconnect", "paused"] as const;
export const ConnectionStatus = Schema.Literals(CONNECTION_STATUSES);

export type ConnectionStatus = typeof ConnectionStatus.Type;

/** What a connection lets its users do: read-only tools, or every tool. */
export const CONNECTION_ACCESS = ["read", "write"] as const;
export const ConnectionAccessLevel = Schema.Literals(CONNECTION_ACCESS);

export type ConnectionAccessLevel = typeof ConnectionAccessLevel.Type;

/**
 * Why a connection needs a reconnect (`vendor.connection_lost`): a token that no longer
 * refreshes, a role that no longer assumes, or an upstream sign-in that ended.
 */
export const CONNECTION_LOST_CODES = ["refresh_failed", "assume_failed", "signed_out"] as const;
export const ConnectionLostCode = Schema.Literals(CONNECTION_LOST_CODES);

export type ConnectionLostCode = typeof ConnectionLostCode.Type;

/** The longest `connection.last_error`, `vendor_scan.error` and `hub_delivery.error`. */
export const ERROR_TEXT_MAX = 300;

export const SCAN_TRIGGERS = ["schedule", "manual", "connect"] as const;
export const ScanTrigger = Schema.Literals(SCAN_TRIGGERS);

export type ScanTrigger = typeof ScanTrigger.Type;

export const SCAN_STATUSES = ["queued", "running", "importing", "done", "failed"] as const;
export const ScanStatus = Schema.Literals(SCAN_STATUSES);

export type ScanStatus = typeof ScanStatus.Type;

/** The statuses of a scan that still runs: one per connection at most. */
export const ACTIVE_SCAN_STATUSES = ["queued", "running", "importing"] as const;

/** Only a `full` scan verifies a fix (spec 9.1.6). */
export const SCAN_COVERAGES = ["full", "partial"] as const;
export const ScanCoverage = Schema.Literals(SCAN_COVERAGES);

export type ScanCoverage = typeof ScanCoverage.Type;

/** Why a scan failed, as a fixed code; `vendor_scan.error` holds the text. */
export const SCAN_ERROR_CODES = [
  "scanner_unavailable",
  "credentials",
  "lease_expired",
  "timeout",
  "output_invalid",
  "import_failed",
  "internal",
] as const;

export const ScanErrorCode = Schema.Literals(SCAN_ERROR_CODES);

export type ScanErrorCode = typeof ScanErrorCode.Type;

export const FINDING_STATUSES = [
  "open",
  "in_progress",
  "resolved",
  "false_positive",
  "wont_fix",
] as const;

export const FindingStatus = Schema.Literals(FINDING_STATUSES);

export type FindingStatus = typeof FindingStatus.Type;

/** Who closed a finding: a member, or a scan that no longer found it. */
export const FINDING_RESOLVED_BY = ["member", "not_found"] as const;
export const FindingResolvedBy = Schema.Literals(FINDING_RESOLVED_BY);

export type FindingResolvedBy = typeof FindingResolvedBy.Type;

// ─── Pentests (phase 3, spec 9.2) ────────────────────────────────────────────────────────────

/**
 * The pentest source kinds, each named after its table: a finished run proves the test took
 * place (`VPM-18`, `TDA-17.4`), and each finding is its own signal.
 */
export const PENTEST_SOURCE_KINDS = ["pentest_run", "pentest_finding"] as const;
export const PentestSourceKind = Schema.Literals(PENTEST_SOURCE_KINDS);

export type PentestSourceKind = typeof PentestSourceKind.Type;

/** What started a run: a member, the app's schedule, or a retest of one finding. */
export const PENTEST_RUN_TRIGGERS = ["manual", "schedule", "retest"] as const;
export const PentestRunTrigger = Schema.Literals(PENTEST_RUN_TRIGGERS);

export type PentestRunTrigger = typeof PentestRunTrigger.Type;

export const PENTEST_RUN_STATUSES = [
  "queued",
  "running",
  "reporting",
  "completed",
  "failed",
  "cancelled",
] as const;

export const PentestRunStatus = Schema.Literals(PENTEST_RUN_STATUSES);

export type PentestRunStatus = typeof PentestRunStatus.Type;

/** The statuses of a run that has not finished: one per workspace at most. */
export const ACTIVE_PENTEST_RUN_STATUSES = ["queued", "running", "reporting"] as const;

/** How a run finished (`pentest.finished`): its last status. Only `completed` is proof. */
export const PENTEST_OUTCOMES = ["completed", "failed", "cancelled"] as const;
export const PentestOutcome = Schema.Literals(PENTEST_OUTCOMES);

export type PentestOutcome = typeof PentestOutcome.Type;

/** Why a run failed, as a fixed code; `pentest_run.error` holds the text. */
export const PENTEST_ERROR_CODES = [
  "runner_unavailable",
  "target_not_owned",
  "target_unreachable",
  "lease_expired",
  "timeout",
  "output_invalid",
  "import_failed",
  "internal",
] as const;

export const PentestErrorCode = Schema.Literals(PENTEST_ERROR_CODES);

export type PentestErrorCode = typeof PentestErrorCode.Type;

/**
 * A pentest finding's status. Only a retest or a rerun resolves it; a member opens it again or
 * accepts it, and acceptance of a high or critical finding needs a risk acceptance.
 */
export const PENTEST_FINDING_STATUSES = ["open", "resolved", "accepted"] as const;
export const PentestFindingStatus = Schema.Literals(PENTEST_FINDING_STATUSES);

export type PentestFindingStatus = typeof PentestFindingStatus.Type;

/** The statuses a member may set on a pentest finding. */
export const PENTEST_FINDING_MEMBER_STATUSES = ["open", "accepted"] as const;
export const PentestFindingMemberStatus = Schema.Literals(PENTEST_FINDING_MEMBER_STATUSES);

export type PentestFindingMemberStatus = typeof PentestFindingMemberStatus.Type;

/** What resolved a pentest finding: a retest of it, or a later run of its app that no longer finds it. */
export const PENTEST_RESOLVED_BY = ["retest", "rerun"] as const;
export const PentestResolvedBy = Schema.Literals(PENTEST_RESOLVED_BY);

export type PentestResolvedBy = typeof PentestResolvedBy.Type;

// ─── Devices (phase 4, spec 9.6) ─────────────────────────────────────────────────────────────

/** The device source kind: one fleet source per workspace and check kind (`<kind>`). */
export const DEVICE_SOURCE_KINDS = ["device"] as const;
export const DeviceSourceKind = Schema.Literals(DEVICE_SOURCE_KINDS);

export type DeviceSourceKind = typeof DeviceSourceKind.Type;

export const DEVICE_PLATFORMS = ["macos", "windows", "linux"] as const;
export const DevicePlatform = Schema.Literals(DEVICE_PLATFORMS);

export type DevicePlatform = typeof DevicePlatform.Type;

/** What the device agent checks. `os_up_to_date` is judged by the API, never by the agent. */
export const DEVICE_CHECK_KINDS = [
  "disk_encryption",
  "screen_lock",
  "password_policy",
  "firewall",
  "antivirus",
  "os_up_to_date",
] as const;

export const DeviceCheckKind = Schema.Literals(DEVICE_CHECK_KINDS);

export type DeviceCheckKind = typeof DeviceCheckKind.Type;

/** The check kinds an agent may report in a check-in. */
export const DEVICE_REPORTABLE_CHECK_KINDS = [
  "disk_encryption",
  "screen_lock",
  "password_policy",
  "firewall",
  "antivirus",
] as const;

export const DeviceReportableCheckKind = Schema.Literals(DEVICE_REPORTABLE_CHECK_KINDS);

export type DeviceReportableCheckKind = typeof DeviceReportableCheckKind.Type;

/**
 * One check's result, and a device's status over its expected checks: `pass` when every one
 * passed at the newest check-in, `fail` when one failed, else `unknown`.
 */
export const DEVICE_CHECK_STATUSES = ["pass", "fail", "unknown"] as const;
export const DeviceCheckStatus = Schema.Literals(DEVICE_CHECK_STATUSES);

export type DeviceCheckStatus = typeof DeviceCheckStatus.Type;

/** The reasons an agent may send with a check: what it read, or why it could not read it. */
export const DEVICE_AGENT_REASONS = [
  "enabled",
  "disabled",
  "command_failed",
  "permission_denied",
  "unrecognized_output",
  "empty_output",
  "timed_out",
] as const;

export const DeviceAgentReason = Schema.Literals(DEVICE_AGENT_REASONS);

export type DeviceAgentReason = typeof DeviceAgentReason.Type;

/**
 * Why a stored check has its status. The API adds `not_reported` (an expected check the
 * check-in left out) and `unverifiable` (output its rule cannot confirm).
 */
export const DEVICE_CHECK_REASONS = [
  ...DEVICE_AGENT_REASONS,
  "not_reported",
  "unverifiable",
] as const;

export const DeviceCheckReason = Schema.Literals(DEVICE_CHECK_REASONS);

export type DeviceCheckReason = typeof DeviceCheckReason.Type;

/** One check's newest result, as `device.checks` holds it. */
export const DeviceCheckResult = Schema.Struct({
  status: DeviceCheckStatus,
  reason: Schema.NullOr(DeviceCheckReason),
  /** ISO time the agent read it. */
  observed_at: Schema.String,
});

export type DeviceCheckResult = typeof DeviceCheckResult.Type;

/** `device.checks`: the newest result per check kind. A kind never expected is absent. */
export const DeviceChecks = Schema.Struct({
  disk_encryption: Schema.optional(DeviceCheckResult),
  screen_lock: Schema.optional(DeviceCheckResult),
  password_policy: Schema.optional(DeviceCheckResult),
  firewall: Schema.optional(DeviceCheckResult),
  antivirus: Schema.optional(DeviceCheckResult),
  os_up_to_date: Schema.optional(DeviceCheckResult),
});

export type DeviceChecks = typeof DeviceChecks.Type;

/** A device with no check-in for this many days is stale (`device.stale`, spec 8.9). */
export const DEVICE_STALE_DAYS = 7;

/** How often the agent checks in. */
export const DEVICE_CHECK_IN_SECONDS = 3600;

/** A device enrolment code works this long, once. */
export const DEVICE_ENROLMENT_TTL_SECONDS = 600;

/** The wire prefixes of the device agent's token and of an enrolment code. */
export const DEVICE_TOKEN_PREFIX = "da1";
export const DEVICE_ENROLMENT_PREFIX = "de1";

// ─── Trust center (phase 4, spec 9.7) ────────────────────────────────────────────────────────

/**
 * Why a trust claim is or is not eligible: the control's state, or an archived framework. Only
 * `passing` is eligible (comp-neo's `eligibility.ts` on our state column).
 */
export const TRUST_CLAIM_REASONS = [
  "passing",
  "failing",
  "incomplete",
  "not_applicable",
  "framework_archived",
] as const;

export const TrustClaimReason = Schema.Literals(TRUST_CLAIM_REASONS);

export type TrustClaimReason = typeof TrustClaimReason.Type;

/** A trust center that was published once is `published` or `withdrawn`; else it has no row. */
export const TRUST_CENTER_STATUSES = ["published", "withdrawn"] as const;
export const TrustCenterStatus = Schema.Literals(TRUST_CENTER_STATUSES);

export type TrustCenterStatus = typeof TrustCenterStatus.Type;

// ─── Policy facts (spec 9.4) ─────────────────────────────────────────────────────────────────

/**
 * The tool facts a policy's text can name. `@comp/compliance/policy-facts` holds their values
 * and the drift rules; the list lives here, so events and the API can name a fact.
 */
export const POLICY_FACTS = [
  "identity_provider",
  "device_management",
  "cloud_provider",
  "code_host",
  "ticketing",
] as const;

export const PolicyFact = Schema.Literals(POLICY_FACTS);

export type PolicyFact = typeof PolicyFact.Type;

/** A tool key, such as `okta` or `google-workspace`, or `none` when the policy names no tool. */
export const ToolKey = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/));

/** The facts of one policy or version. A fact its text does not use is absent. */
export const PolicyFacts = Schema.Struct({
  identity_provider: Schema.optional(ToolKey),
  device_management: Schema.optional(ToolKey),
  cloud_provider: Schema.optional(ToolKey),
  code_host: Schema.optional(ToolKey),
  ticketing: Schema.optional(ToolKey),
});

export type PolicyFacts = typeof PolicyFacts.Type;

/** Where a risk came from; every kind but `member` is a hub risk, one per source. */
export const RISK_SOURCE_KINDS = [
  "member",
  "vendor_finding",
  "pentest_finding",
  "vendor_document",
  "control_gap",
  "framework",
] as const;

export const RiskSourceKind = Schema.Literals(RISK_SOURCE_KINDS);

export type RiskSourceKind = typeof RiskSourceKind.Type;

export const RISK_TREATMENTS = ["undecided", "mitigate", "accept", "transfer", "avoid"] as const;
export const RiskTreatment = Schema.Literals(RISK_TREATMENTS);

export type RiskTreatment = typeof RiskTreatment.Type;

export const RISK_STATUSES = ["open", "closed"] as const;
export const RiskStatus = Schema.Literals(RISK_STATUSES);

export type RiskStatus = typeof RiskStatus.Type;

/** Who linked a risk to a control: the catalog, a member, or the hub's `RiskWriter`. */
export const RISK_CONTROL_SOURCES = ["catalog", "member", "hub"] as const;
export const RiskControlSource = Schema.Literals(RISK_CONTROL_SOURCES);

export type RiskControlSource = typeof RiskControlSource.Type;

export const HUB_DELIVERY_STATUSES = ["pending", "running", "done", "failed"] as const;
export const HubDeliveryStatus = Schema.Literals(HUB_DELIVERY_STATUSES);

export type HubDeliveryStatus = typeof HubDeliveryStatus.Type;

/** A likelihood or impact score: 1 to 5. */
export const ScoreLevel = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));

/** The longest summary a proof or signal holds. */
export const PROOF_SUMMARY_MAX = 300;

/** The longest task description, in bytes. */
export const TASK_DESCRIPTION_MAX_BYTES = 4096;

/** An acceptance expires at most this many days after it is made. */
export const ACCEPTANCE_MAX_DAYS = 365;

const DAY_MS = 86_400_000;

/** The database counts from the transaction's start, a little before the check: leave a minute. */
const ACCEPTANCE_CLOCK_MS = 60_000;

/** The latest moment an acceptance made at `now` may expire (spec 4.8, 9.1.6). */
export function latestAcceptanceExpiry(now: Date) {
  return new Date(now.getTime() + ACCEPTANCE_MAX_DAYS * DAY_MS - ACCEPTANCE_CLOCK_MS);
}

/** Why an acceptance's expiry is refused: not after now, or later than the latest; else null. */
export function acceptanceExpiryProblem(expiresAt: Date, now: Date): "past" | "too_late" | null {
  if (expiresAt.getTime() <= now.getTime()) return "past";

  return expiresAt.getTime() > latestAcceptanceExpiry(now).getTime() ? "too_late" : null;
}

const localDay = (date: Date) =>
  [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");

/** The last local calendar day an acceptance made at `now` may end on. */
export const latestAcceptanceDay = (now: Date) => localDay(latestAcceptanceExpiry(now));

/**
 * The expiry a form sends for a local calendar day: the day's last second, or on the last
 * allowed day the latest moment, so every day the form offers is one the API accepts.
 */
export function acceptanceExpiresAt(day: string, now: Date) {
  const close = new Date(`${day}T23:59:59`);
  const latest = latestAcceptanceExpiry(now);

  return day === localDay(latest) && close > latest ? latest : close;
}

/**
 * Why a form's expiry day is refused: today or earlier (`past`), or later than the API takes
 * (`too_late`); else null.
 */
export function acceptanceDayProblem(day: string, now: Date): "past" | "too_late" | null {
  if (day <= localDay(now)) return "past";

  return acceptanceExpiryProblem(acceptanceExpiresAt(day, now), now);
}

/** Whether a value is one of a fixed set, for code that reads `text` columns. */
export function isOneOf<const L extends readonly string[]>(
  values: L,
  value: string,
): value is L[number] {
  return values.some((candidate) => candidate === value);
}

/** The fixed sets by column, for checks that walk every set. */
export const COMPLIANCE_SETS = {
  "framework.status": literals(FRAMEWORK_STATUSES),
  "framework.score_unit": literals(SCORE_UNITS),
  "framework.source": literals(SOURCES),
  "requirement.source": literals(SOURCES),
  "requirement_control.relationship": literals(RELATIONSHIPS),
  "requirement_control.source": literals(SOURCES),
  "control.source": literals(SOURCES),
  "control.status": literals(CONTROL_STATUSES),
  "control.state": literals(CONTROL_STATES),
  "control.evidence_status": literals(CONTROL_EVIDENCE_STATUSES),
  "evidence.status": literals(EVIDENCE_STATUSES),
  "evidence.frequency": literals(EVIDENCE_FREQUENCIES),
  "evidence.source": literals(SOURCES),
  "evidence_proof.origin_kind": literals(PROOF_ORIGINS),
  "control_signal.outcome": literals(SIGNAL_OUTCOMES),
  "control_signal.severity": literals(SEVERITIES),
  "control_signal.source_kind": literals(SOURCE_KINDS),
  "control_signal.linked_by": literals(LINKED_BY),
  "task.status": literals(TASK_STATUSES),
  "task.priority": literals(TASK_PRIORITIES),
  "person.employment": literals(EMPLOYMENTS),
  "person.status": literals(PERSON_STATUSES),
  "person.source": literals(PERSON_SOURCES),
  "person_check.kind": literals(PERSON_CHECK_KINDS),
  "person_check.status": literals(PERSON_CHECK_STATUSES),
  "policy.status": literals(POLICY_STATUSES),
  "policy.review_frequency": literals(REVIEW_FREQUENCIES),
  "policy_version.status": literals(POLICY_VERSION_STATUSES),
  "policy_version.source": literals(POLICY_VERSION_SOURCES),
  "vendor.criticality": literals(VENDOR_CRITICALITIES),
  "vendor.status": literals(VENDOR_STATUSES),
  "vendor_document.kind": literals(VENDOR_DOCUMENT_KINDS),
  "vendor_document.status": literals(VENDOR_DOCUMENT_STATUSES),
  "vendor_document.opinion": literals(REPORT_OPINIONS),
  "vendor_requirement.status": literals(VENDOR_REQUIREMENT_STATUSES),
  "risk.source_kind": literals(RISK_SOURCE_KINDS),
  "risk.treatment": literals(RISK_TREATMENTS),
  "risk.status": literals(RISK_STATUSES),
  "risk_control.source": literals(RISK_CONTROL_SOURCES),
  "hub_delivery.status": literals(HUB_DELIVERY_STATUSES),
  "source_control_link.source_kind": literals(LINK_SOURCE_KINDS),
  "source_control_link.linked_by": literals(LINKED_BY),
  "connection.status": literals(CONNECTION_STATUSES),
  "connection.access": literals(CONNECTION_ACCESS),
  "vendor_scan.trigger": literals(SCAN_TRIGGERS),
  "vendor_scan.status": literals(SCAN_STATUSES),
  "vendor_scan.coverage": literals(SCAN_COVERAGES),
  "vendor_scan.error_code": literals(SCAN_ERROR_CODES),
  "vendor_finding.severity": literals(SEVERITIES),
  "vendor_finding.status": literals(FINDING_STATUSES),
  "vendor_finding.resolved_by": literals(FINDING_RESOLVED_BY),
  "policy_version.drift_fact": literals(POLICY_FACTS),
  "pentest_run.trigger": literals(PENTEST_RUN_TRIGGERS),
  "pentest_run.status": literals(PENTEST_RUN_STATUSES),
  "pentest_run.error_code": literals(PENTEST_ERROR_CODES),
  "pentest_finding.severity": literals(SEVERITIES),
  "pentest_finding.status": literals(PENTEST_FINDING_STATUSES),
  "pentest_finding.resolved_by": literals(PENTEST_RESOLVED_BY),
  "device.platform": literals(DEVICE_PLATFORMS),
  "device.status": literals(DEVICE_CHECK_STATUSES),
  "trust_claim.reason": literals(TRUST_CLAIM_REASONS),
  "trust_center.status": literals(TRUST_CENTER_STATUSES),
} as const;
