import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import { CLOCK_EVENTS, DEDUPE_KEYS } from "./dedupe.ts";
import { defineEvent, eventField, isEventField } from "./define.ts";
import {
  CUSTOMER_EVENTS,
  decodeEvent,
  EVENT_LABELS,
  EVENT_TYPES,
  EVENTS,
  emittersOf,
  encodePayload,
  isEventType,
  STEP_EVENTS,
} from "./index.ts";
import { LISTENER_ID } from "./listener.ts";

const stored = {
  id: "wfe_0123456789ABCDEFGHIJKLMN",
  workspaceId: "org_1",
  actorUserId: null,
  occurredAt: new Date("2026-12-03T10:00:00.000Z"),
  depth: 0,
};

/** A stored `framework.changed` row, decoded. */
const frameworkChanged = (key: string, change: string) =>
  decodeEvent({
    ...stored,
    type: "framework.changed",
    subjectId: "frm_0123456789ABCDEFGHIJKLMN",
    payload: { key, change },
  });

/** A stored `control.updated` row, decoded. */
const controlUpdated = (change: string) =>
  decodeEvent({
    ...stored,
    type: "control.updated",
    subjectId: "ctl_0123456789ABCDEFGHIJKLMN",
    payload: { change },
  });

describe("event catalog", () => {
  test("every event has a subject, a label, an audience and a payload of ids and codes", () => {
    for (const type of EVENT_TYPES) {
      const event = EVENTS[type];

      expect(type).toMatch(/^[a-z_]+\.[a-z_]+$/);
      expect(event.subject).toBeTruthy();
      expect(EVENT_LABELS[type]).toStartWith("When ");
      expect(["customer", "internal", "retired"]).toContain(event.audience);

      for (const field of Object.values(event.payload)) expect(isEventField(field)).toBe(true);
    }
  });

  test("refuses a payload field that is free text", () => {
    expect(() =>
      defineEvent({
        subject: "vendor",
        audience: "internal",
        label: "When a vendor is renamed",
        payload: { name: Schema.String },
      }),
    ).toThrow("payload.name must be an eventField id or code");
  });

  test("the CRM's events are retired, and the picker offers customer events only", () => {
    expect(EVENTS["company.created"].audience).toBe("retired");
    expect(CUSTOMER_EVENTS).toContain("control.state_changed");
    expect(CUSTOMER_EVENTS).not.toContain("company.created");
    expect(CUSTOMER_EVENTS).not.toContain("control_signal.changed");
    expect(STEP_EVENTS).toContain("company.created");
    expect(STEP_EVENTS).not.toContain("evidence.due");
  });

  test("only the research and fill events name the system workflows that emit them", () => {
    expect(EVENT_TYPES.filter((type) => emittersOf(type).length > 0)).toEqual([
      "company.researched",
      "contact.researched",
      "deal.researched",
      "field.filled",
    ]);
    expect(emittersOf("field.filled")).toEqual(["fill-field"]);
  });

  test("every clock event has a dedupe key", () => {
    for (const [type, key] of Object.entries(CLOCK_EVENTS)) {
      expect(isEventType(type)).toBe(true);
      expect(DEDUPE_KEYS[key]).toBeFunction();
    }
  });

  test("dedupe keys hold the kind and the time value", () => {
    const when = new Date("2026-12-03T10:00:00.000Z");

    expect(DEDUPE_KEYS.adopt("frm_1", when)).toBe("adopt:frm_1:2026-12-03T10:00:00.000Z");
    expect(DEDUPE_KEYS.due("evd_1", "expired", when)).toBe(
      "due:evd_1:expired:2026-12-03T10:00:00.000Z",
    );
    expect(DEDUPE_KEYS.day("org_1", "2026-12-03")).toBe("day:org_1:2026-12-03");
  });

  test("listener ids are kebab case", () => {
    expect(LISTENER_ID.test("control-state")).toBe(true);
    expect(LISTENER_ID.test("controlState")).toBe(false);
    expect(LISTENER_ID.test("-state")).toBe(false);
  });
});

describe("decodeEvent", () => {
  test("decodes the payload of its type", () => {
    const decoded = decodeEvent({
      ...stored,
      type: "control.state_changed",
      subjectId: "ctl_0123456789ABCDEFGHIJKLMN",
      payload: { from: "incomplete", to: "passing" },
    });

    expect(Result.isSuccess(decoded)).toBe(true);
  });

  test("refuses an unknown type, a bad code and an id of another kind", () => {
    const bad = [
      {
        type: "control.state_changed",
        subjectId: "vnd_0123456789ABCDEFGHIJKLMN",
        payload: { from: "incomplete", to: "passing" },
      },
      { type: "control.deleted", subjectId: "ctl_x", payload: {} },
      {
        type: "control.state_changed",
        subjectId: "ctl_0123456789ABCDEFGHIJKLMN",
        payload: { from: "incomplete", to: "green" },
      },
      {
        type: "policy.published",
        subjectId: "pol_0123456789ABCDEFGHIJKLMN",
        payload: { versionId: "ctl_0123456789ABCDEFGHIJKLMN" },
      },
    ];

    for (const row of bad) expect(Result.isFailure(decodeEvent({ ...stored, ...row }))).toBe(true);
  });

  test("an optional or nullable code may be left out or null", () => {
    expect(
      Result.isSuccess(
        decodeEvent({
          ...stored,
          type: "vendor.created",
          subjectId: "vnd_0123456789ABCDEFGHIJKLMN",
          payload: {},
        }),
      ),
    ).toBe(true);
    expect(
      Result.isSuccess(
        decodeEvent({
          ...stored,
          type: "control_signal.changed",
          subjectId: "sgl_0123456789ABCDEFGHIJKLMN",
          payload: { sourceKind: "policy", outcome: "void", severity: null },
        }),
      ),
    ).toBe(true);
  });

  test("a framework structure change names the framework key and what it touched", () => {
    for (const change of ["details", "requirements", "links"]) {
      expect(Result.isSuccess(frameworkChanged("custom-acme-standard", change))).toBe(true);
    }

    expect(Result.isFailure(frameworkChanged("custom-acme-standard", "controls"))).toBe(true);
    expect(Result.isFailure(frameworkChanged("Acme Standard", "details"))).toBe(true);
    expect(EVENTS["framework.changed"].audience).toBe("internal");
  });

  test("a control update may change its definition or its evidence items", () => {
    for (const change of ["status", "owner", "notes", "definition", "evidence"]) {
      expect(Result.isSuccess(controlUpdated(change))).toBe(true);
    }

    expect(Result.isFailure(controlUpdated("weight"))).toBe(true);
  });

  test("encodes a payload for the column", () => {
    expect(encodePayload("framework.adopted", { key: "soc2" })).toEqual({ key: "soc2" });
    expect(() => encodePayload("framework.adopted", { key: "SOC 2" })).toThrow();
  });
});

describe("eventField", () => {
  test("ids accept the subject's prefix or an older UUID, and better-auth ids", () => {
    const control = Schema.decodeUnknownResult(eventField.id("control"));
    const user = Schema.decodeUnknownResult(eventField.id("user"));

    expect(Result.isSuccess(control("ctl_0123456789ABCDEFGHIJKLMN"))).toBe(true);
    expect(Result.isSuccess(control(crypto.randomUUID()))).toBe(true);
    expect(Result.isFailure(control("vnd_0123456789ABCDEFGHIJKLMN"))).toBe(true);
    expect(Result.isSuccess(user("Xy7_abc-123"))).toBe(true);
    expect(Result.isFailure(user("not an id"))).toBe(true);
  });
});

const finding = "vfd_0123456789ABCDEFGHIJKLMN";

const linksChanged = (subjectId: string) =>
  decodeEvent({
    ...stored,
    type: "control_link.changed",
    subjectId,
    payload: { sourceKind: "vendor_finding" },
  });

describe("phase 2 events", () => {
  test("connection events carry the connection id and the integration", () => {
    const decoded = decodeEvent({
      ...stored,
      type: "vendor.connected",
      subjectId: "vnd_0123456789ABCDEFGHIJKLMN",
      payload: { connectionId: "cnx_0123456789ABCDEFGHIJKLMN", integration: "aws" },
    });

    expect(Result.isSuccess(decoded)).toBe(true);
    expect(
      Result.isSuccess(
        decodeEvent({
          ...stored,
          type: "vendor.connection_lost",
          subjectId: "vnd_0123456789ABCDEFGHIJKLMN",
          payload: {
            connectionId: "cnx_0123456789ABCDEFGHIJKLMN",
            integration: "custom:ccn_0123456789ABCDEFGHIJKLMN",
            code: "assume_failed",
          },
        }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        decodeEvent({
          ...stored,
          type: "vendor.connected",
          subjectId: "vnd_0123456789ABCDEFGHIJKLMN",
          payload: { connectionId: "cnx_0123456789ABCDEFGHIJKLMN", integration: "AWS account" },
        }),
      ),
    ).toBe(true);
  });

  test("control_link.changed is about a finding or a vendor requirement", () => {
    expect(Result.isSuccess(linksChanged(finding))).toBe(true);
    expect(Result.isSuccess(linksChanged("vrq_0123456789ABCDEFGHIJKLMN"))).toBe(true);
    expect(Result.isFailure(linksChanged("vnd_0123456789ABCDEFGHIJKLMN"))).toBe(true);
  });

  test("the picker offers the customer events of vendors, scans, findings and reports", () => {
    for (const type of [
      "vendor.connected",
      "vendor.connection_lost",
      "vendor_scan.completed",
      "vendor_finding.found",
      "vendor_finding.status_changed",
      "vendor_document.analyzed",
      "vendor_document.expired",
    ] as const) {
      expect(CUSTOMER_EVENTS).toContain(type);
    }

    for (const type of [
      "vendor_document.added",
      "vendor_document.expiring",
      "vendor_requirement.decided",
      "control_link.changed",
    ] as const) {
      expect(CUSTOMER_EVENTS).not.toContain(type);
    }
  });

  test("scan, connection and report dedupe keys", () => {
    const when = new Date("2026-12-03T10:00:00.000Z");

    expect(DEDUPE_KEYS.scanFinding("vsc_1", finding, "fix_verified")).toBe(
      `scan:vsc_1:finding:${finding}:fix_verified`,
    );
    expect(DEDUPE_KEYS.scanCompleted("vsc_1")).toBe("scan:vsc_1:completed");
    expect(DEDUPE_KEYS.connectionLost("cnx_1", when)).toBe("lost:cnx_1:2026-12-03T10:00:00.000Z");
    expect(DEDUPE_KEYS.report("vdc_1", "expiring", when)).toBe(
      "report:vdc_1:expiring:2026-12-03T10:00:00.000Z",
    );
  });
});

/** A stored phase 3 event with a payload of codes. */
const decodePhase3 = (type: string, subjectId: string, payload: Readonly<Record<string, string>>) =>
  decodeEvent({ ...stored, type, subjectId, payload });

describe("phase 3 events", () => {
  const run = "ptr_0123456789ABCDEFGHIJKLMN";
  const pentestFinding = "ptf_0123456789ABCDEFGHIJKLMN";
  const policy = "pol_0123456789ABCDEFGHIJKLMN";
  const decode = decodePhase3;

  test("pentest events are about a run or a finding, with fixed codes", () => {
    expect(Result.isSuccess(decode("pentest.finished", run, { outcome: "completed" }))).toBe(true);
    expect(
      Result.isSuccess(decode("pentest_finding.found", pentestFinding, { severity: "high" })),
    ).toBe(true);
    expect(
      Result.isSuccess(decode("pentest_finding.resolved", pentestFinding, { by: "retest" })),
    ).toBe(true);
    expect(
      Result.isSuccess(
        decode("pentest_finding.status_changed", pentestFinding, { status: "accepted" }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(decode("pentest_finding.resolved", pentestFinding, { by: "member" })),
    ).toBe(true);
    expect(
      Result.isFailure(decode("pentest.finished", pentestFinding, { outcome: "completed" })),
    ).toBe(true);
  });

  test("drift events name one policy fact", () => {
    expect(
      Result.isSuccess(
        decodeEvent({
          ...stored,
          type: "policy.drift_detected",
          subjectId: policy,
          payload: { fact: "identity_provider" },
        }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        decodeEvent({
          ...stored,
          type: "policy.drift_resolved",
          subjectId: policy,
          payload: { fact: "okta" },
        }),
      ),
    ).toBe(true);
  });

  test("the picker offers pentest and drift events", () => {
    for (const type of [
      "pentest.finished",
      "pentest_finding.found",
      "pentest_finding.resolved",
      "pentest_finding.reopened",
      "pentest_finding.status_changed",
      "policy.drift_detected",
      "policy.drift_resolved",
      "policy.declined",
    ] as const) {
      expect(CUSTOMER_EVENTS).toContain(type);
    }
  });

  test("drift and pentest dedupe keys", () => {
    expect(DEDUPE_KEYS.drift(policy, "identity_provider", "0a1b2c3d", 2)).toBe(
      `drift:${policy}:identity_provider:0a1b2c3d:2`,
    );
    expect(DEDUPE_KEYS.driftResolved(policy, "identity_provider", 2)).toBe(
      `drift_resolved:${policy}:identity_provider:2`,
    );
    expect(DEDUPE_KEYS.pentestFinished(run)).toBe(`pentest:${run}:finished`);
    expect(DEDUPE_KEYS.pentestFinding(run, pentestFinding, "reopened")).toBe(
      `pentest:${run}:finding:${pentestFinding}:reopened`,
    );
  });
});

describe("phase 4 events", () => {
  const device = "dev_0123456789ABCDEFGHIJKLMN";
  const claim = "tcl_0123456789ABCDEFGHIJKLMN";
  const framework = "frm_0123456789ABCDEFGHIJKLMN";

  test("device events are about a device, and a check-in says whether it complies", () => {
    expect(
      Result.isSuccess(
        decodeEvent({
          ...stored,
          type: "device.checked",
          subjectId: device,
          payload: { compliant: "no" },
        }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        decodeEvent({
          ...stored,
          type: "device.checked",
          subjectId: device,
          payload: { compliant: "maybe" },
        }),
      ),
    ).toBe(true);
    expect(
      Result.isSuccess(
        decodeEvent({ ...stored, type: "device.removed", subjectId: device, payload: {} }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        decodeEvent({ ...stored, type: "device.stale", subjectId: claim, payload: {} }),
      ),
    ).toBe(true);
  });

  test("a lost claim names its framework", () => {
    expect(
      Result.isSuccess(
        decodeEvent({
          ...stored,
          type: "trust_center.claim_lost",
          subjectId: claim,
          payload: { frameworkId: framework },
        }),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        decodeEvent({
          ...stored,
          type: "trust_center.claim_lost",
          subjectId: claim,
          payload: { frameworkId: device },
        }),
      ),
    ).toBe(true);
  });

  test("the picker offers device and trust center events", () => {
    for (const type of [
      "device.checked",
      "device.removed",
      "device.stale",
      "trust_center.claim_lost",
    ] as const) {
      expect(CUSTOMER_EVENTS).toContain(type);
    }
  });

  test("device and claim dedupe keys", () => {
    const when = new Date("2026-12-03T10:00:00.000Z");

    expect(DEDUPE_KEYS.deviceCheckIn(device, "run-1")).toBe(`check_in:${device}:run-1`);
    expect(DEDUPE_KEYS.deviceRemoved(device, when)).toBe(
      `removed:${device}:2026-12-03T10:00:00.000Z`,
    );
    expect(DEDUPE_KEYS.stale(device, when)).toBe(`stale:${device}:2026-12-03T10:00:00.000Z`);
    expect(DEDUPE_KEYS.claimLost(claim, when)).toBe(`claim_lost:${claim}:2026-12-03T10:00:00.000Z`);
  });
});
