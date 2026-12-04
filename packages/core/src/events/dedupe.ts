/**
 * Event dedupe keys (spec 8.6). `workflow_event` keeps one event per workspace and key, so a
 * producer's retry, or a clock window that repeats, records nothing new. Each key holds the event
 * kind and the time value it is about, so a later value (a new fix-by date, a new review date)
 * gives a new event.
 */

const at = (time: Date) => time.toISOString();

/** A UTC day, `YYYY-MM-DD`. */
export const utcDay = (time: Date) => at(time).slice(0, 10);

export const DEDUPE_KEYS = {
  /** `framework.adopted`, once per adoption or restore. */
  adopt: (frameworkId: string, adoptedAt: Date) => `adopt:${frameworkId}:${at(adoptedAt)}`,
  /** `control.state_changed`, once per state change. */
  state: (controlId: string, stateChangedAt: Date) => `state:${controlId}:${at(stateChangedAt)}`,
  /** `control_signal.overdue` (clock). */
  overdue: (signalId: string, fixBy: Date) => `overdue:${signalId}:${at(fixBy)}`,
  /** `evidence.due` (clock). */
  due: (evidenceId: string, kind: "due_soon" | "expired", validUntil: Date) =>
    `due:${evidenceId}:${kind}:${at(validUntil)}`,
  /** `person_check.expired` (clock). */
  check: (personCheckId: string, validUntil: Date) => `check:${personCheckId}:${at(validUntil)}`,
  /** `policy.review_due` (clock). */
  review: (policyId: string, kind: "due_soon" | "overdue", nextReviewAt: Date) =>
    `review:${policyId}:${kind}:${at(nextReviewAt)}`,
  /** `vendor.review_due` (clock). */
  vendorReview: (vendorId: string, reviewDueAt: Date) =>
    `vendor_review:${vendorId}:${at(reviewDueAt)}`,
  /**
   * `risk_acceptance.expiring` and `risk_acceptance.expired` (clock). A revoke records `expired`
   * with the same key, so the clock adds nothing later.
   */
  acceptance: (acceptanceId: string, kind: "expiring" | "expired", expiresAt: Date) =>
    `acceptance:${acceptanceId}:${kind}:${at(expiresAt)}`,
  /**
   * `vendor_finding.found`, `.reopened` and `.fix_verified`, once per finding and scan (the scan
   * job's import).
   */
  scanFinding: (scanId: string, findingId: string, kind: "found" | "reopened" | "fix_verified") =>
    `scan:${scanId}:finding:${findingId}:${kind}`,
  /** `vendor_scan.completed`, once per scan. */
  scanCompleted: (scanId: string) => `scan:${scanId}:completed`,
  /** `vendor.connection_lost`, once per failure: `updatedAt` is the connection's at the failure. */
  connectionLost: (connectionId: string, updatedAt: Date) =>
    `lost:${connectionId}:${at(updatedAt)}`,
  /** `vendor_document.expiring` and `vendor_document.expired` (clock). */
  report: (documentId: string, kind: "expiring" | "expired", validUntil: Date) =>
    `report:${documentId}:${kind}:${at(validUntil)}`,
  /**
   * `policy.drift_detected`, once per detection of a policy fact: the observed set of tools
   * (`observedHash` in `@comp/compliance/policy-facts`) and the count of detections of that fact
   * (`policy_drift.detections`), so the same drift coming back is a new one. Also the operation
   * id of the drift draft's agent session.
   */
  drift: (policyId: string, fact: string, observedHash: string, detection: number) =>
    `drift:${policyId}:${fact}:${observedHash}:${detection}`,
  /** `policy.drift_resolved`, once per detection it resolves. */
  driftResolved: (policyId: string, fact: string, detection: number) =>
    `drift_resolved:${policyId}:${fact}:${detection}`,
  /** `pentest.finished`, once per run. */
  pentestFinished: (runId: string) => `pentest:${runId}:finished`,
  /** `pentest_finding.found`, `.resolved` and `.reopened`, once per finding and run (the runner). */
  pentestFinding: (runId: string, findingId: string, kind: "found" | "resolved" | "reopened") =>
    `pentest:${runId}:finding:${findingId}:${kind}`,
  /** `device.checked`, once per check-in: the agent's run id, so a retried check-in adds nothing. */
  deviceCheckIn: (deviceId: string, runId: string) => `check_in:${deviceId}:${runId}`,
  /** `device.removed`, once per removal; a device enrolled again can be removed again. */
  deviceRemoved: (deviceId: string, removedAt: Date) => `removed:${deviceId}:${at(removedAt)}`,
  /** `device.stale` (clock, the `device` adapter): the newest check-in it is stale since. */
  stale: (deviceId: string, lastCheckInAt: Date) => `stale:${deviceId}:${at(lastCheckInAt)}`,
  /**
   * `browser_signin.lost`, once per loss, and `.restored`, once per sign-in after it: `at` is
   * the sign-in's `lost_at`, or its `updated_at` when it was saved again.
   */
  signinLost: (signinId: string, lostAt: Date) => `signin_lost:${signinId}:${at(lostAt)}`,
  signinRestored: (signinId: string, savedAt: Date) => `signin_saved:${signinId}:${at(savedAt)}`,
  /**
   * `trust_center.claim_lost`, once per loss: `updatedAt` is the claim's when it became
   * ineligible, so a claim lost, won back and lost again tells again.
   */
  claimLost: (claimId: string, updatedAt: Date) => `claim_lost:${claimId}:${at(updatedAt)}`,
  /** `workspace.day_closed` (clock). */
  day: (workspaceId: string, day: string) => `day:${workspaceId}:${day}`,
} as const;

export type DedupeKeyName = keyof typeof DEDUPE_KEYS;

/** The clock's events and the key each one records with (spec 8.9). */
export const CLOCK_EVENTS = {
  "control_signal.overdue": "overdue",
  "evidence.due": "due",
  "person_check.expired": "check",
  "policy.review_due": "review",
  "vendor.review_due": "vendorReview",
  "risk_acceptance.expiring": "acceptance",
  "risk_acceptance.expired": "acceptance",
  "vendor_document.expiring": "report",
  "vendor_document.expired": "report",
  "device.stale": "stale",
  "workspace.day_closed": "day",
} as const satisfies Readonly<Record<string, DedupeKeyName>>;
