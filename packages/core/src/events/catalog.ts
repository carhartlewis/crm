import {
  CONNECTION_LOST_CODES,
  CONTROL_STATES,
  FINDING_STATUSES,
  LINK_SOURCE_KINDS,
  PERSON_CHECK_KINDS,
  PERSON_CHECK_STATUSES,
  PERSON_SOURCES,
  PENTEST_FINDING_STATUSES,
  PENTEST_OUTCOMES,
  PENTEST_RESOLVED_BY,
  PERSON_STATUSES,
  POLICY_FACTS,
  PROOF_ORIGINS,
  REPORT_OPINIONS,
  RISK_SOURCE_KINDS,
  SCAN_COVERAGES,
  SEVERITIES,
  SIGNAL_OUTCOMES,
  SOURCE_KINDS,
  TASK_PRIORITIES,
  VENDOR_DOCUMENT_KINDS,
  VENDOR_REQUIREMENT_STATUSES,
} from "../compliance/index.ts";

import { defineEvent, eventField } from "./define.ts";

/**
 * The event catalog (ADR 0054, spec 8.2): every event the outbox (`workflow_event`) holds, with
 * its subject, its trigger label, who sees it and its payload. The hub's listeners and the
 * workflow triggers read the same catalog. Client-safe.
 */

const FRAMEWORK_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRODUCER = /^(?:member|agent|workflow|hub:[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const frameworkKey = eventField.token(FRAMEWORK_KEY);
const producer = eventField.token(PRODUCER);
const dueKind = eventField.code(["due_soon", "overdue"]);
const riskSource = { sourceKind: eventField.code(RISK_SOURCE_KINDS) };
const acceptedRisk = { riskId: eventField.id("risk") };

const proof = {
  evidenceId: eventField.id("evidence"),
  originKind: eventField.code(PROOF_ORIGINS),
};

/** What a vendor update changed, when one field did. */
export const VENDOR_CHANGES = [
  "status",
  "owner",
  "criticality",
  "review",
  "domain",
  "integration",
  "details",
] as const;

const vendorChange = { change: eventField.optional(eventField.code(VENDOR_CHANGES)) };

/** What a framework structure change touched (ADR 0067). */
export const FRAMEWORK_CHANGES = ["details", "requirements", "links"] as const;

/**
 * What a control update changed: a member's status, owner or notes, or an owner's or admin's
 * definition or evidence items (ADR 0067).
 */
export const CONTROL_CHANGES = ["status", "owner", "notes", "definition", "evidence"] as const;

/** What a policy update changed: the field that matters most, when one did. */
export const POLICY_CHANGES = [
  "restored",
  "name",
  "description",
  "owner",
  "approver",
  "review",
  "controls",
] as const;

/** A catalog id of `@comp/integrations`, or `custom:<connectorId>`. */
const INTEGRATION = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|custom:[A-Za-z0-9_-]+)$/;

const connectionChange = {
  connectionId: eventField.id("connection"),
  integration: eventField.token(INTEGRATION),
};

const findingSeverity = { severity: eventField.code(SEVERITIES) };
const policyFact = { fact: eventField.code(POLICY_FACTS) };
const reportKind = { kind: eventField.code(VENDOR_DOCUMENT_KINDS) };

export const EVENTS = {
  // Frameworks and controls.
  "framework.adopted": defineEvent({
    subject: "framework",
    audience: "customer",
    label: "When a framework is adopted",
    payload: { key: frameworkKey },
  }),
  "framework.archived": defineEvent({
    subject: "framework",
    audience: "customer",
    label: "When a framework is archived",
    payload: { key: frameworkKey },
  }),
  // A member's new framework order changes the order a trust center lists them in.
  "framework.reordered": defineEvent({
    subject: "framework",
    audience: "internal",
    label: "When frameworks are reordered",
    payload: { key: frameworkKey },
  }),
  // An owner, an admin or the agent changed a framework's details, requirements or links.
  "framework.changed": defineEvent({
    subject: "framework",
    audience: "internal",
    label: "When a framework's structure changes",
    payload: { key: frameworkKey, change: eventField.code(FRAMEWORK_CHANGES) },
  }),
  "control.updated": defineEvent({
    subject: "control",
    audience: "internal",
    label: "When a member changes a control",
    payload: { change: eventField.code(CONTROL_CHANGES) },
  }),
  "control.state_changed": defineEvent({
    subject: "control",
    audience: "customer",
    label: "When a control changes state",
    payload: { from: eventField.code(CONTROL_STATES), to: eventField.code(CONTROL_STATES) },
  }),

  // Evidence and signals.
  "evidence_proof.added": defineEvent({
    subject: "evidence_proof",
    audience: "internal",
    label: "When proof is added",
    payload: proof,
  }),
  "evidence_proof.revoked": defineEvent({
    subject: "evidence_proof",
    audience: "internal",
    label: "When proof is revoked",
    payload: proof,
  }),
  "evidence.due": defineEvent({
    subject: "evidence",
    audience: "internal",
    label: "When evidence falls due",
    payload: { kind: eventField.code(["due_soon", "expired"]) },
  }),
  "control_signal.changed": defineEvent({
    subject: "control_signal",
    audience: "internal",
    label: "When a control signal changes",
    payload: {
      sourceKind: eventField.code(SOURCE_KINDS),
      outcome: eventField.code(SIGNAL_OUTCOMES),
      severity: eventField.nullable(eventField.code(SEVERITIES)),
    },
  }),
  "control_signal.overdue": defineEvent({
    subject: "control_signal",
    audience: "internal",
    label: "When a failing signal passes its fix-by date",
    payload: { severity: eventField.nullable(eventField.code(SEVERITIES)) },
  }),

  // Tasks.
  "task.created": defineEvent({
    subject: "task",
    audience: "customer",
    label: "When a task is created",
    payload: { producer, priority: eventField.code(TASK_PRIORITIES) },
  }),
  "task.completed": defineEvent({
    subject: "task",
    audience: "customer",
    label: "When a task is completed",
    payload: { producer },
  }),
  // A hub task's records changed while it stayed open (ADR 0059): its words are written again.
  "task.items_changed": defineEvent({
    subject: "task",
    audience: "internal",
    label: "When the records of a task change",
    payload: { producer },
  }),

  // People.
  "person.added": defineEvent({
    subject: "person",
    audience: "customer",
    label: "When a person is added",
    payload: { source: eventField.code(PERSON_SOURCES) },
  }),
  "person.updated": defineEvent({
    subject: "person",
    audience: "customer",
    label: "When a person is updated",
    payload: { status: eventField.code(PERSON_STATUSES) },
  }),
  "person_check.decided": defineEvent({
    subject: "person_check",
    audience: "internal",
    label: "When a person check is decided",
    payload: {
      kind: eventField.code(PERSON_CHECK_KINDS),
      status: eventField.code(PERSON_CHECK_STATUSES),
    },
  }),
  "person_check.expired": defineEvent({
    subject: "person_check",
    audience: "internal",
    label: "When a person check expires",
    payload: { kind: eventField.code(PERSON_CHECK_KINDS) },
  }),

  // Policies.
  "policy.created": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy is created",
    payload: {},
  }),
  "policy.published": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy is published",
    payload: { versionId: eventField.id("policy_version") },
  }),
  "policy.unpublished": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy is unpublished",
    payload: { versionId: eventField.id("policy_version") },
  }),
  "policy.declined": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy draft is declined",
    payload: { versionId: eventField.id("policy_version") },
  }),
  "policy.updated": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy is updated",
    payload: { change: eventField.code(POLICY_CHANGES) },
  }),
  "policy.archived": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy is archived",
    payload: {},
  }),
  "policy.review_due": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy is due for review",
    payload: { kind: dueKind },
  }),

  // Policy drift (phase 3, spec 9.4): a fact of a published policy no longer matches the tools
  // the workspace is seen to use, or matches them again.
  "policy.drift_detected": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy no longer matches the tools in use",
    payload: policyFact,
  }),
  "policy.drift_resolved": defineEvent({
    subject: "policy",
    audience: "customer",
    label: "When a policy matches the tools in use again",
    payload: policyFact,
  }),

  // Vendors.
  "vendor.created": defineEvent({
    subject: "vendor",
    audience: "customer",
    label: "When a vendor is added",
    payload: vendorChange,
  }),
  "vendor.updated": defineEvent({
    subject: "vendor",
    audience: "customer",
    label: "When a vendor is updated",
    payload: vendorChange,
  }),
  "vendor.archived": defineEvent({
    subject: "vendor",
    audience: "customer",
    label: "When a vendor is archived",
    payload: vendorChange,
  }),
  "vendor.review_due": defineEvent({
    subject: "vendor",
    audience: "customer",
    label: "When a vendor is due for review",
    payload: { kind: dueKind },
  }),

  // Vendor connections and scans (phase 2, spec 9.1).
  "vendor.connected": defineEvent({
    subject: "vendor",
    audience: "customer",
    label: "When a vendor is connected",
    payload: connectionChange,
  }),
  "vendor.disconnected": defineEvent({
    subject: "vendor",
    audience: "customer",
    label: "When a vendor is disconnected",
    payload: connectionChange,
  }),
  "vendor.connection_lost": defineEvent({
    subject: "vendor",
    audience: "customer",
    label: "When a vendor connection needs a reconnect",
    payload: { ...connectionChange, code: eventField.code(CONNECTION_LOST_CODES) },
  }),
  "vendor_scan.completed": defineEvent({
    subject: "vendor_scan",
    audience: "customer",
    label: "When a vendor scan completes",
    payload: { coverage: eventField.code(SCAN_COVERAGES) },
  }),
  "vendor_finding.found": defineEvent({
    subject: "vendor_finding",
    audience: "customer",
    label: "When a scan finds a new issue",
    payload: findingSeverity,
  }),
  "vendor_finding.reopened": defineEvent({
    subject: "vendor_finding",
    audience: "customer",
    label: "When a scan finds an issue again",
    payload: findingSeverity,
  }),
  "vendor_finding.fix_verified": defineEvent({
    subject: "vendor_finding",
    audience: "customer",
    label: "When a scan confirms a fix",
    payload: findingSeverity,
  }),
  "vendor_finding.status_changed": defineEvent({
    subject: "vendor_finding",
    audience: "customer",
    label: "When a finding's status changes",
    payload: { status: eventField.code(FINDING_STATUSES) },
  }),

  // Vendor reports (phase 2, spec 9.3).
  "vendor_document.added": defineEvent({
    subject: "vendor_document",
    audience: "internal",
    label: "When a vendor report is added",
    payload: reportKind,
  }),
  "vendor_document.analyzed": defineEvent({
    subject: "vendor_document",
    audience: "customer",
    label: "When a vendor report is read",
    payload: {
      opinion: eventField.nullable(eventField.code(REPORT_OPINIONS)),
      exceptions: eventField.code(["none", "some"]),
    },
  }),
  "vendor_document.expiring": defineEvent({
    subject: "vendor_document",
    audience: "internal",
    label: "When a vendor report is about to expire",
    payload: reportKind,
  }),
  "vendor_document.expired": defineEvent({
    subject: "vendor_document",
    audience: "customer",
    label: "When a vendor report expires",
    payload: reportKind,
  }),
  "vendor_requirement.decided": defineEvent({
    subject: "vendor_requirement",
    audience: "internal",
    label: "When a customer requirement from a vendor report is decided",
    payload: { status: eventField.code(VENDOR_REQUIREMENT_STATUSES) },
  }),

  // Pentests (phase 3, spec 9.2).
  "pentest.finished": defineEvent({
    subject: "pentest_run",
    audience: "customer",
    label: "When a pentest finishes",
    payload: { outcome: eventField.code(PENTEST_OUTCOMES) },
  }),
  "pentest_finding.found": defineEvent({
    subject: "pentest_finding",
    audience: "customer",
    label: "When a pentest finds a new issue",
    payload: findingSeverity,
  }),
  "pentest_finding.resolved": defineEvent({
    subject: "pentest_finding",
    audience: "customer",
    label: "When a pentest confirms a fix",
    payload: { by: eventField.code(PENTEST_RESOLVED_BY) },
  }),
  "pentest_finding.reopened": defineEvent({
    subject: "pentest_finding",
    audience: "customer",
    label: "When a pentest finds a fixed issue again",
    payload: findingSeverity,
  }),
  "pentest_finding.status_changed": defineEvent({
    subject: "pentest_finding",
    audience: "customer",
    label: "When a pentest finding's status changes",
    payload: { status: eventField.code(PENTEST_FINDING_STATUSES) },
  }),

  // Devices (phase 4, spec 9.6). A check-in, a removal or a week without a check-in changes the
  // device's person's checks and the workspace's fleet signals.
  "device.checked": defineEvent({
    subject: "device",
    audience: "customer",
    label: "When a device checks in",
    payload: { compliant: eventField.code(["yes", "no"]) },
  }),
  "device.removed": defineEvent({
    subject: "device",
    audience: "customer",
    label: "When a device is removed",
    payload: {},
  }),
  "device.stale": defineEvent({
    subject: "device",
    audience: "customer",
    label: "When a device stops checking in",
    payload: {},
  }),

  // Trust center (phase 4, spec 9.7): a claim the published site shows is no longer eligible.
  "trust_center.claim_lost": defineEvent({
    subject: "trust_claim",
    audience: "customer",
    label: "When the trust center loses a claim",
    payload: { frameworkId: eventField.id("framework") },
  }),

  // Browser sign-ins (ADR 0058): a scheduled capture's saved sign-in stopped working, works
  // again, or was removed.
  "browser_signin.lost": defineEvent({
    subject: "browser_signin",
    audience: "customer",
    label: "When a saved browser sign-in needs a new sign-in",
    payload: {},
  }),
  "browser_signin.restored": defineEvent({
    subject: "browser_signin",
    audience: "customer",
    label: "When a saved browser sign-in works again",
    payload: {},
  }),
  "browser_signin.removed": defineEvent({
    subject: "browser_signin",
    audience: "customer",
    label: "When a saved browser sign-in is removed",
    payload: {},
  }),

  // Control links (phase 2, spec 9.1.6). The subject is the source whose links a member edited.
  "control_link.changed": defineEvent({
    subject: "link_source",
    audience: "internal",
    label: "When a member changes a source's control links",
    payload: { sourceKind: eventField.code(LINK_SOURCE_KINDS) },
  }),

  // Risks.
  "risk.created": defineEvent({
    subject: "risk",
    audience: "customer",
    label: "When a risk is created",
    payload: riskSource,
  }),
  "risk.updated": defineEvent({
    subject: "risk",
    audience: "customer",
    label: "When a risk is updated",
    payload: riskSource,
  }),
  "risk.closed": defineEvent({
    subject: "risk",
    audience: "customer",
    label: "When a risk is closed",
    payload: riskSource,
  }),
  "risk.accepted": defineEvent({
    subject: "risk_acceptance",
    audience: "customer",
    label: "When a risk is accepted",
    payload: acceptedRisk,
  }),
  "risk_acceptance.expiring": defineEvent({
    subject: "risk_acceptance",
    audience: "internal",
    label: "When a risk acceptance is about to expire",
    payload: acceptedRisk,
  }),
  "risk_acceptance.expired": defineEvent({
    subject: "risk_acceptance",
    audience: "internal",
    label: "When a risk acceptance expires",
    payload: acceptedRisk,
  }),

  // The workspace.
  "member.joined": defineEvent({
    subject: "user",
    audience: "customer",
    label: "When someone joins the workspace",
    payload: {},
  }),
  "workspace.day_closed": defineEvent({
    subject: "workspace",
    audience: "internal",
    label: "When a day ends",
    payload: { day: eventField.token(DAY) },
  }),

  // The CRM's events. Stored workflow versions still name them, so they still decode.
  "company.created": defineEvent({
    subject: "company",
    audience: "retired",
    label: "When a company is created",
    payload: {},
  }),
  "contact.created": defineEvent({
    subject: "contact",
    audience: "retired",
    label: "When a contact is created",
    payload: {},
  }),
  "deal.created": defineEvent({
    subject: "deal",
    audience: "retired",
    label: "When a deal is created",
    payload: {},
  }),
  "deal.stage_changed": defineEvent({
    subject: "deal",
    audience: "retired",
    label: "When a deal changes stage",
    payload: {},
  }),
  "company.researched": defineEvent({
    subject: "company",
    audience: "retired",
    label: "When a company is researched",
    payload: {},
    emitters: ["research-company"],
  }),
  "contact.researched": defineEvent({
    subject: "contact",
    audience: "retired",
    label: "When a contact is researched",
    payload: {},
    emitters: ["research-contact"],
  }),
  "deal.researched": defineEvent({
    subject: "deal",
    audience: "retired",
    label: "When a deal is researched",
    payload: {},
    emitters: ["research-deal"],
  }),
  "field.filled": defineEvent({
    subject: "field",
    audience: "retired",
    label: "When a field is filled",
    payload: {},
    emitters: ["fill-field"],
  }),
  "mailbox.sync_due": defineEvent({
    subject: "user",
    audience: "internal",
    label: "When a mailbox is due to sync",
    payload: {},
  }),
} as const;
