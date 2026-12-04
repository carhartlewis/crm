import { TASK_RULES, taskKindByRef } from "@comp/compliance/tasks";

/**
 * The words people read for each fixed value of the compliance tables. State shows as an icon
 * and one of these words, never a hue (spec 4.9).
 */

export const CONTROL_STATE_LABELS = {
  passing: "Passing",
  failing: "Failing",
  incomplete: "Incomplete",
  accepted: "Accepted",
  not_applicable: "Not applicable",
} satisfies Record<string, string>;

export const CONTROL_STATUS_LABELS = {
  not_started: "Not started",
  in_progress: "In progress",
  implemented: "Implemented",
  inherited: "Inherited",
  not_applicable: "Not applicable",
} satisfies Record<string, string>;

export const EVIDENCE_STATUS_LABELS = {
  current: "Current",
  due_soon: "Due soon",
  expired: "Expired",
  incomplete: "Incomplete",
  none: "No proof",
} satisfies Record<string, string>;

export const FREQUENCY_LABELS = {
  once: "Once",
  monthly: "Monthly",
  quarterly: "Quarterly",
  semi_annual: "Every 6 months",
  yearly: "Yearly",
} satisfies Record<string, string>;

export const RELATIONSHIP_LABELS = {
  equal: "Equal",
  subset_of: "Subset of",
  intersects_with: "Intersects with",
} satisfies Record<string, string>;

export const SIGNAL_OUTCOME_LABELS = {
  pass: "Pass",
  fail: "Fail",
  accepted: "Accepted",
  void: "Void",
} satisfies Record<string, string>;

export const SEVERITY_LABELS = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
} satisfies Record<string, string>;

export const TASK_STATUS_LABELS = {
  open: "Open",
  in_progress: "In progress",
  done: "Done",
  canceled: "Canceled",
} satisfies Record<string, string>;

export const TASK_PRIORITY_LABELS = {
  urgent: "Urgent",
  high: "High",
  normal: "Normal",
  low: "Low",
} satisfies Record<string, string>;

/** Where a task came from (spec 4.4), by producer and hub listener. */
export function taskSourceLabel(producer: string, subjectRef: string | null) {
  if (producer === "member") return "Member";

  if (producer === "agent") return "Agent";

  if (producer === "workflow") return "Workflow";

  // A kind task reads as its records' rule does; a failing source's, as its kind of source.
  const [kindRule = "", kindSub = ""] = taskKindByRef(subjectRef)?.key.split(":") ?? [];

  const ref = kindRule
    ? kindRule === "fail_signal"
      ? `signal:${kindSub}`
      : (Object.values(TASK_RULES).find((entry) => entry.id === kindRule)?.prefix ?? "")
    : (subjectRef ?? "");

  const [first = "", second = ""] = ref.split(":");
  const rule = first === "signal" ? second : first;

  const byRule = labelOf(TASK_SOURCE_BY_RULE, rule);

  if (byRule !== rule) return byRule;

  const listener = producer.slice(4);
  const byListener = labelOf(TASK_SOURCE_BY_LISTENER, listener);

  return byListener === listener ? "Comp AI" : byListener;
}

const TASK_SOURCE_BY_RULE = {
  vendor_finding: "Vendor scan",
  "vendor-finding": "Vendor scan",
  pentest: "Pentest",
  pentest_finding: "Pentest",
  vendor_document: "Vendor report",
  vendor_requirement: "Vendor report",
  policy: "Policy",
  person: "People",
  workforce: "People",
  evidence: "Evidence",
  risk: "Risk",
  risk_acceptance: "Risk",
  device: "Devices",
  device_return: "Devices",
  policy_review: "Policy",
  policy_drift: "Policy",
  person_check: "People",
  vendor: "Vendor",
  vendor_report: "Vendor",
  connection: "Vendor",
  risk_register: "Risk",
  pentest_run: "Pentest",
  browser_signin: "Evidence",
} satisfies Record<string, string>;

const TASK_SOURCE_BY_LISTENER = {
  evidence: "Evidence",
  "people-directory": "People",
  risks: "Risk",
} satisfies Record<string, string>;

export const TASK_SOURCES = [
  "Member",
  "Vendor",
  "Vendor scan",
  "Pentest",
  "Vendor report",
  "Policy",
  "People",
  "Evidence",
  "Risk",
  "Devices",
  "Workflow",
  "Agent",
] as const;

export const EMPLOYMENT_LABELS = {
  employee: "Employee",
  contractor: "Contractor",
} satisfies Record<string, string>;

export const PERSON_STATUS_LABELS = {
  joining: "Joining",
  active: "Active",
  leaving: "Leaving",
  left: "Left",
} satisfies Record<string, string>;

export const CHECK_KIND_LABELS = {
  background_check: "Background check",
  policy_acknowledgement: "Policy acknowledgement",
  security_awareness: "Security awareness",
  departure: "Departure",
  device: "Device",
} satisfies Record<string, string>;

export const CHECK_STATUS_LABELS = {
  pending: "Pending",
  passed: "Passed",
  failed: "Failed",
  exempt: "Exempt",
  expired: "Expired",
} satisfies Record<string, string>;

export const POLICY_STATUS_LABELS = {
  draft: "Draft",
  in_review: "In review",
  published: "Published",
  archived: "Archived",
} satisfies Record<string, string>;

export const VERSION_STATUS_LABELS = {
  draft: "Draft",
  approved: "Approved",
  published: "Published",
  declined: "Declined",
  superseded: "Superseded",
} satisfies Record<string, string>;

export const REVIEW_FREQUENCY_LABELS = {
  quarterly: "Quarterly",
  semi_annual: "Every 6 months",
  yearly: "Yearly",
} satisfies Record<string, string>;

export const CRITICALITY_LABELS = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
} satisfies Record<string, string>;

export const VENDOR_STATUS_LABELS = {
  in_review: "In review",
  approved: "Approved",
  active: "Active",
  archived: "Archived",
} satisfies Record<string, string>;

export const DOCUMENT_KIND_LABELS = {
  soc2_type2: "SOC 2 Type 2",
  soc2_type1: "SOC 2 Type 1",
  iso27001: "ISO 27001",
  pentest_letter: "Pentest letter",
  dpa: "DPA",
  other: "Other",
} satisfies Record<string, string>;

export const OPINION_LABELS = {
  unqualified: "Unqualified",
  qualified: "Qualified",
  adverse: "Adverse",
} satisfies Record<string, string>;

export const REQUIREMENT_STATUS_LABELS = {
  open: "Open",
  met: "Met",
  not_applicable: "Not applicable",
} satisfies Record<string, string>;

export const TREATMENT_LABELS = {
  undecided: "Undecided",
  mitigate: "Mitigate",
  accept: "Accept",
  transfer: "Transfer",
  avoid: "Avoid",
} satisfies Record<string, string>;

export const RISK_STATUS_LABELS = {
  open: "Open",
  closed: "Closed",
} satisfies Record<string, string>;

export const RISK_SOURCE_LABELS = {
  member: "Member",
  vendor_finding: "Vendor scan",
  pentest_finding: "Pentest",
  vendor_document: "Vendor report",
  framework: "Framework catalog",
  control_gap: "Control gap",
} satisfies Record<string, string>;

export const SOC2_PROFILE_LABELS = {
  security: "Security",
  availability: "Availability",
  confidentiality: "Confidentiality",
  processing_integrity: "Processing integrity",
  privacy: "Privacy",
} satisfies Record<string, string>;

export const SCOPE_COVERS_LABELS = {
  yes: "Covers the service",
  no: "Doesn't cover it",
  unknown: "Unknown",
} satisfies Record<string, string>;

export const CONNECTION_STATUS_LABELS = {
  active: "Connected",
  needs_reconnect: "Needs reconnect",
  paused: "Paused",
} satisfies Record<string, string>;

export const ACCESS_LABELS = { read: "Read", write: "Write" } satisfies Record<string, string>;

export const FINDING_STATUS_LABELS = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
  false_positive: "False positive",
  wont_fix: "Will not fix",
} satisfies Record<string, string>;

export const SCAN_COVERAGE_LABELS = {
  full: "Full coverage",
  partial: "Partial coverage",
} satisfies Record<string, string>;

/** Why a scan failed, as the sheet says it (spec 9.1.5). */
export const SCAN_ERROR_LABELS = {
  scanner_unavailable: "The scanner isn't available",
  credentials: "The account refused the scan",
  lease_expired: "The scan stopped responding",
  timeout: "The scan took too long",
  output_invalid: "The scan's output couldn't be read",
  import_failed: "The results couldn't be saved",
  internal: "Something went wrong",
} satisfies Record<string, string>;

export const PENTEST_RUN_STATUS_LABELS = {
  queued: "Queued",
  running: "Running",
  reporting: "Writing the report",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
} satisfies Record<string, string>;

export const PENTEST_TRIGGER_LABELS = {
  manual: "Manual",
  schedule: "Schedule",
  retest: "Retest",
} satisfies Record<string, string>;

/** Why a run failed, as the sheet says it (spec 9.2). */
export const PENTEST_ERROR_LABELS = {
  runner_unavailable: "The pentest runner isn't available",
  target_not_owned: "The app isn't on the workspace's domain",
  target_unreachable: "The app couldn't be reached",
  lease_expired: "The run stopped responding",
  timeout: "The run took too long",
  output_invalid: "The run's output couldn't be read",
  import_failed: "The results couldn't be saved",
  internal: "Something went wrong",
} satisfies Record<string, string>;

export const PENTEST_FINDING_STATUS_LABELS = {
  open: "Open",
  accepted: "Accepted",
  resolved: "Resolved",
} satisfies Record<string, string>;

export const PENTEST_RESOLVED_BY_LABELS = {
  retest: "A retest confirmed the fix",
  rerun: "A later run no longer found it",
} satisfies Record<string, string>;

export const LINKED_BY_LABELS = {
  jev: "Comp AI",
  rule: "Rule",
  member: "Member",
} satisfies Record<string, string>;

export const DEVICE_PLATFORM_LABELS = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
} satisfies Record<string, string>;

export const DEVICE_CHECK_KIND_LABELS = {
  disk_encryption: "Disk encryption",
  screen_lock: "Screen lock",
  password_policy: "Password policy",
  firewall: "Firewall",
  antivirus: "Antivirus",
  os_up_to_date: "OS up to date",
} satisfies Record<string, string>;

/** One check's result. */
export const DEVICE_CHECK_STATUS_LABELS = {
  pass: "Pass",
  fail: "Fail",
  unknown: "Unknown",
} satisfies Record<string, string>;

/** A device as a whole: its checks, or no recent check-in, or removed (spec 9.6). */
export const DEVICE_STATE_LABELS = {
  pass: "Passing",
  fail: "Failing",
  unknown: "Not checked",
  stale: "Stale",
  removed: "Removed",
} satisfies Record<string, string>;

/** Why a check has its result: what the agent read, or why it couldn't. */
export const DEVICE_CHECK_REASON_LABELS = {
  enabled: "On",
  disabled: "Off",
  command_failed: "The check couldn't run",
  permission_denied: "The agent needs permission",
  unrecognized_output: "Output Comp AI doesn't recognise",
  empty_output: "No output",
  timed_out: "Timed out",
  not_reported: "Not reported",
  unverifiable: "Couldn't be verified",
} satisfies Record<string, string>;

export const TRUST_CLAIM_REASON_LABELS = {
  passing: "Passing",
  failing: "Failing",
  incomplete: "Incomplete",
  not_applicable: "Not applicable",
  framework_archived: "Framework archived",
} satisfies Record<string, string>;

/** A claim as the trust center sees it (spec 9.7). */
export const TRUST_CLAIM_STATE_LABELS = {
  shown: "Shown",
  lost: "Lost",
  eligible: "Not published yet",
  ineligible: "Not eligible",
} satisfies Record<string, string>;

/** A label from a map, or the raw value when the map doesn't know it. */
export function labelOf(labels: Readonly<Record<string, string>>, value: string): string;
export function labelOf(
  labels: Readonly<Record<string, string>>,
  value: string | null,
): string | null;
export function labelOf(labels: Readonly<Record<string, string>>, value: string | null) {
  return value === null ? null : (labels[value] ?? value);
}

/** Options for a picker or facet, in the map's order. */
export const optionsOf = (labels: Readonly<Record<string, string>>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));
