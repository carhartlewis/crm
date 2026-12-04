import { describe, expect, test } from "bun:test";
import { SOURCE_KINDS } from "@comp/core/compliance";
import { EVENT_TYPES, type HubEvent } from "@comp/core/events";
import { addDays } from "../state.ts";
import { CORE_TASK_EVENTS } from "../tasks.ts";
import {
  ADAPTER_CLOCK,
  ADAPTER_EVENTS,
  ADAPTER_TASK_RULES,
  ADAPTERS,
  isAcceptableReport,
  type PolicyState,
  policySignals,
  type RiskRegisterState,
  riskAcceptanceSignals,
  riskRegisterSignals,
  TASK_EVENTS,
  type VendorDocumentState,
  type VendorState,
  vendorSignals,
  type WorkforceState,
  workforceSignals,
} from "./index.ts";

const now = new Date("2026-12-03T12:00:00.000Z");
const days = (count: number) => addDays(now, count);

function event<T extends HubEvent["type"]>(
  type: T,
  subjectId: string,
  payload: Extract<HubEvent, { type: T }>["payload"],
): HubEvent {
  // SAFETY: `type` and `payload` are checked against each other by the parameter types.
  return {
    id: "evt",
    type,
    workspaceId: "wsp_1",
    subjectId,
    actorUserId: null,
    occurredAt: now,
    payload,
    depth: 0,
  } as HubEvent;
}

describe("the adapter registry (8.10)", () => {
  test("one adapter per source kind, each under its own kind", () => {
    expect(Object.keys(ADAPTERS).toSorted()).toEqual([...SOURCE_KINDS].toSorted());

    for (const kind of SOURCE_KINDS) expect(ADAPTERS[kind].kind).toBe(kind);
  });

  test("every listed event is in the catalog", () => {
    const clock = ADAPTER_CLOCK.map((column) => column.event);

    for (const type of [...ADAPTER_EVENTS, ...TASK_EVENTS, ...clock]) {
      expect(EVENT_TYPES).toContain(type);
    }
  });

  test("the tasks listener's events are its core events plus every adapter rule's events", () => {
    const expected = new Set([
      ...CORE_TASK_EVENTS,
      ...ADAPTER_TASK_RULES.flatMap((rule) => rule.events),
    ]);

    expect(new Set(TASK_EVENTS)).toEqual(expected);
    expect(ADAPTER_TASK_RULES.map((rule) => rule.id).toSorted()).toEqual([
      "customer_requirement",
      "device_check",
      "device_return",
      "person_check",
      "policy_drift",
      "policy_review",
      "reconnect",
      "vendor_review",
    ]);
  });

  test("rule adapters name their controls; the policy adapter reads them from its source", () => {
    expect(ADAPTERS.workforce.links).toEqual({
      by: "rule",
      controls: ["HRS-05", "HRS-08.2", "HRS-06.1", "SAT-04", "HRS-12", "IAC-04.2"],
    });
    expect(ADAPTERS.vendor.links).toEqual({ by: "rule", controls: ["TPM-15", "TPM-10"] });
    expect(ADAPTERS.risk_register.links).toEqual({
      by: "rule",
      controls: ["RSK-09", "RSK-11", "RSK-17"],
    });
    expect(ADAPTERS.risk_acceptance.links).toEqual({ by: "rule", controls: ["GOV-04.2"] });
    expect(ADAPTERS.policy.links).toEqual({ by: "source" });
  });

  test("the clock columns of the adapters (8.9)", () => {
    expect(ADAPTER_CLOCK).toEqual([
      {
        table: "person_check",
        column: "valid_until",
        event: "person_check.expired",
        offsetsDays: [0],
      },
      {
        table: "policy",
        column: "next_review_at",
        event: "policy.review_due",
        offsetsDays: [-14, 0],
      },
      { table: "vendor", column: "review_due_at", event: "vendor.review_due", offsetsDays: [0] },
      {
        table: "vendor_document",
        column: "valid_until",
        event: "vendor_document.expiring",
        offsetsDays: [-30],
      },
      {
        table: "vendor_document",
        column: "valid_until",
        event: "vendor_document.expired",
        offsetsDays: [0],
      },
      { table: "device", column: "last_check_in_at", event: "device.stale", offsetsDays: [7] },
    ]);
  });
});

describe("sources of an event", () => {
  test("a person event changes every check kind; a check event only its own kind", () => {
    const { sourcesOf } = ADAPTERS.workforce;

    expect(sourcesOf(event("person.added", "psn_1", { source: "manual" }))).toEqual([
      "background_check",
      "policy_acknowledgement",
      "security_awareness",
      "departure",
    ]);
    expect(
      sourcesOf(
        event("person_check.decided", "pck_1", { kind: "security_awareness", status: "passed" }),
      ),
    ).toEqual(["security_awareness"]);
    expect(sourcesOf(event("person_check.expired", "pck_1", { kind: "device" }))).toEqual([]);
  });

  test("policy, vendor and acceptance sources are the subject; the register is the workspace", () => {
    expect(ADAPTERS.policy.sourcesOf(event("policy.archived", "pol_1", {}))).toEqual(["pol_1"]);
    expect(ADAPTERS.vendor.sourcesOf(event("vendor.updated", "vnd_1", {}))).toEqual(["vnd_1"]);
    expect(
      ADAPTERS.risk_acceptance.sourcesOf(event("risk.accepted", "rac_1", { riskId: "rsk_1" })),
    ).toEqual(["rac_1"]);
    expect(
      ADAPTERS.risk_register.sourcesOf(event("risk.closed", "rsk_1", { sourceKind: "member" })),
    ).toEqual(["wsp_1"]);
  });
});

// ─── Workforce ───────────────────────────────────────────────────────────────────────────────

const workforce = (overrides: Partial<WorkforceState>): WorkforceState => ({
  kind: "background_check",
  people: [],
  checks: [],
  ...overrides,
});

/** The controls and ERL items one passing person proves for a kind. */
const workforcePass = (kind: WorkforceState["kind"], status: "active" | "left") =>
  workforceSignals(
    {
      kind,
      people: [{ id: "psn_1", status, leftAt: status === "left" ? days(-10) : null }],
      checks: [{ id: "pck_1", personId: "psn_1", status: "passed", validUntil: null }],
    },
    now,
  ).map((draft) => [draft.scfControlId, draft.evidenceCodes]);

const departureOutcome = (leftAt: Date) =>
  workforceSignals(
    { kind: "departure", people: [{ id: "psn_1", status: "left", leftAt }], checks: [] },
    now,
  )[0]?.outcome;

describe("workforce signals (9.5)", () => {
  test("nobody in scope: void", () => {
    const drafts = workforceSignals(
      workforce({ people: [{ id: "psn_1", status: "left", leftAt: days(-10) }] }),
      now,
    );

    expect(drafts.map((draft) => [draft.scfControlId, draft.outcome])).toEqual([
      ["HRS-05", "void"],
    ]);
  });

  test("someone in scope without a counting check: a medium fail with no fix-by", () => {
    const [draft] = workforceSignals(
      workforce({
        people: [
          { id: "psn_1", status: "active", leftAt: null },
          { id: "psn_2", status: "joining", leftAt: null },
        ],
        checks: [
          { id: "pck_1", personId: "psn_1", status: "passed", validUntil: null },
          { id: "pck_2", personId: "psn_2", status: "passed", validUntil: days(-1) },
        ],
      }),
      now,
    );

    expect(draft).toMatchObject({ outcome: "fail", severity: "medium", fixBy: null, proof: null });
  });

  test("everyone with a counting check: pass on its ERL items, valid until the earliest expiry", () => {
    const [draft] = workforceSignals(
      workforce({
        people: [
          { id: "psn_1", status: "active", leftAt: null },
          { id: "psn_2", status: "active", leftAt: null },
          { id: "psn_3", status: "left", leftAt: days(-3) },
        ],
        checks: [
          { id: "pck_1", personId: "psn_1", status: "passed", validUntil: days(200) },
          { id: "pck_2", personId: "psn_1", status: "passed", validUntil: days(20) },
          { id: "pck_3", personId: "psn_2", status: "exempt", validUntil: days(100) },
        ],
      }),
      now,
    );

    expect(draft?.outcome).toBe("pass");
    expect(draft?.evidenceCodes).toEqual(["E-HRS-17"]);
    expect(draft?.proof?.validUntil).toEqual(days(100));
    expect(draft?.proof?.details).toMatchObject({ people: 2, checkIds: ["pck_1", "pck_3"] });
  });

  test("with no check expiry the proof takes the control cadence", () => {
    const [draft] = workforceSignals(
      workforce({
        people: [{ id: "psn_1", status: "active", leftAt: null }],
        checks: [{ id: "pck_1", personId: "psn_1", status: "passed", validUntil: null }],
      }),
      now,
    );

    expect(draft?.proof?.validUntil).toBeNull();
  });

  test("each kind proves its own controls and items, never another kind's", () => {
    expect(workforcePass("policy_acknowledgement", "active")).toEqual([
      ["HRS-08.2", ["E-HRS-18"]],
      ["HRS-06.1", ["E-HRS-22"]],
    ]);
    expect(workforcePass("security_awareness", "active")).toEqual([
      ["SAT-04", ["E-SAT-02", "E-SAT-04"]],
    ]);
    expect(workforcePass("departure", "left")).toEqual([
      ["HRS-12", ["E-HRS-19"]],
      ["IAC-04.2", ["E-HRS-19"]],
    ]);
  });

  test("the departure scope is people who left in the last 90 days", () => {
    expect(departureOutcome(days(-89))).toBe("fail");
    expect(departureOutcome(days(-91))).toBe("void");
  });

  test("a new check changes the source version", () => {
    const base = workforce({
      people: [{ id: "psn_1", status: "active", leftAt: null }],
      checks: [{ id: "pck_1", personId: "psn_1", status: "passed", validUntil: days(10) }],
    });

    const renewed = workforce({
      people: base.people,
      checks: [{ id: "pck_1", personId: "psn_1", status: "passed", validUntil: days(375) }],
    });

    expect(workforceSignals(base, now)[0]?.sourceVersion).not.toBe(
      workforceSignals(renewed, now)[0]?.sourceVersion,
    );
    expect(workforceSignals(base, now)[0]?.sourceVersion).toBe(
      workforceSignals(base, days(1))[0]?.sourceVersion,
    );
  });
});

// ─── Policy ──────────────────────────────────────────────────────────────────────────────────

const PUBLISHED: PolicyState["published"] = {
  versionId: "plv_2",
  revision: 2,
  approvedById: "usr_1",
  publishedAt: days(-30),
};

const POLICY_CONTROLS: PolicyState["controls"] = [
  { scfControlId: "IAC-01", evidenceCode: "E-GOV-01.16" },
  { scfControlId: "GOV-02", evidenceCode: null },
];

const policy = (
  status: "draft" | "published" | "archived",
  nextReviewAt: Date | null,
): PolicyState["policy"] => ({ id: "pol_1", name: "Access Control Policy", status, nextReviewAt });

describe("policy signals (9.8)", () => {
  test("archived: void", () => {
    const drafts = policySignals(
      { policy: policy("archived", days(100)), published: PUBLISHED, controls: POLICY_CONTROLS },
      now,
    );

    expect(drafts.map((draft) => draft.outcome)).toEqual(["void", "void"]);
  });

  test("no published version: medium fail", () => {
    const drafts = policySignals(
      { policy: policy("draft", null), published: null, controls: POLICY_CONTROLS },
      now,
    );

    expect(drafts.map((draft) => [draft.outcome, draft.severity, draft.fixBy])).toEqual([
      ["fail", "medium", null],
      ["fail", "medium", null],
    ]);
  });

  test("review date passed: medium fail", () => {
    const [draft] = policySignals(
      { policy: policy("published", days(-1)), published: PUBLISHED, controls: POLICY_CONTROLS },
      now,
    );

    expect(draft?.outcome).toBe("fail");
  });

  test("published and not due: pass on the link's ERL item, else the ATT item", () => {
    const drafts = policySignals(
      { policy: policy("published", days(200)), published: PUBLISHED, controls: POLICY_CONTROLS },
      now,
    );

    expect(drafts.map((draft) => [draft.scfControlId, draft.outcome, draft.evidenceCodes])).toEqual(
      [
        ["IAC-01", "pass", ["E-GOV-01.16"]],
        ["GOV-02", "pass", []],
      ],
    );
    expect(drafts[0]?.proof?.validUntil).toEqual(days(200));
    expect(drafts[0]?.sourceVersion).toBe(`published:plv_2:${days(200).toISOString()}`);
  });

  test("a policy with no linked control has no signals", () => {
    expect(
      policySignals(
        { policy: policy("published", days(200)), published: PUBLISHED, controls: [] },
        now,
      ),
    ).toEqual([]);
  });
});

// ─── Vendor ──────────────────────────────────────────────────────────────────────────────────

const report = (overrides: Partial<VendorDocumentState>): VendorDocumentState => ({
  id: "vdc_1",
  kind: "soc2_type2",
  periodStart: days(-400),
  periodEnd: days(-35),
  validUntil: days(330),
  opinion: "unqualified",
  scopeCoversService: null,
  ...overrides,
});

const vendor = (
  overrides: Partial<VendorState["vendor"]>,
  documents: readonly VendorDocumentState[] = [],
): VendorState => ({
  vendor: {
    id: "vnd_1",
    name: "Acme Cloud",
    status: "active",
    criticality: "critical",
    reviewDueAt: days(180),
    ...overrides,
  },
  documents,
});

const vendorOutcomes = (state: VendorState) =>
  vendorSignals(state, now).map((draft) => draft.outcome);

const highVendor = (documents: readonly VendorDocumentState[]) =>
  vendorOutcomes(vendor({ criticality: "high" }, documents));

const isoAccepted = (scopeCoversService: "yes" | "no" | "unknown", validUntil = days(100)) =>
  isAcceptableReport(
    report({ kind: "iso27001", opinion: null, scopeCoversService, validUntil }),
    now,
  );

describe("vendor signals (9.3)", () => {
  test("archived: void; in review: fail; review passed: fail", () => {
    expect(vendorOutcomes(vendor({ status: "archived" }, [report({})]))).toEqual(["void", "void"]);
    expect(vendorOutcomes(vendor({ status: "in_review" }, [report({})]))).toEqual(["fail", "fail"]);
    expect(vendorOutcomes(vendor({ reviewDueAt: days(-1) }, [report({})]))).toEqual([
      "fail",
      "fail",
    ]);
  });

  test("critical with a current unqualified SOC 2 report: pass until the earlier date", () => {
    const drafts = vendorSignals(vendor({}, [report({})]), now);

    expect(drafts.map((draft) => [draft.scfControlId, draft.outcome, draft.evidenceCodes])).toEqual(
      [
        ["TPM-15", "pass", ["E-TPM-03"]],
        ["TPM-10", "pass", ["E-TPM-02"]],
      ],
    );
    expect(drafts[0]?.proof?.validUntil).toEqual(days(180));
    expect(drafts[0]?.proof?.details).toMatchObject({ documentId: "vdc_1", kind: "soc2_type2" });
  });

  test("high without an acceptable report: fail", () => {
    expect(highVendor([])).toEqual(["fail", "fail"]);
    expect(highVendor([report({ validUntil: days(-1) })])).toEqual(["fail", "fail"]);
    expect(highVendor([report({ opinion: "qualified" })])).toEqual(["fail", "fail"]);
    expect(highVendor([report({ opinion: "adverse" })])).toEqual(["fail", "fail"]);
    expect(highVendor([report({ kind: "pentest_letter" }), report({ kind: "dpa" })])).toEqual([
      "fail",
      "fail",
    ]);
  });

  test("an ISO 27001 certificate counts only while valid and covering the service", () => {
    expect(isoAccepted("yes")).toBe(true);
    expect(isoAccepted("no")).toBe(false);
    expect(isoAccepted("unknown")).toBe(false);
    expect(isoAccepted("yes", days(-1))).toBe(false);
    expect(
      vendorOutcomes(
        vendor({}, [report({ kind: "iso27001", opinion: null, scopeCoversService: "yes" })]),
      ),
    ).toEqual(["pass", "pass"]);
  });

  test("medium or low: pass on the approval, valid until the review date", () => {
    const drafts = vendorSignals(vendor({ criticality: "low" }), now);

    expect(drafts.map((draft) => draft.outcome)).toEqual(["pass", "pass"]);
    expect(drafts[0]?.proof?.validUntil).toEqual(days(180));
  });
});

// ─── Risk register ───────────────────────────────────────────────────────────────────────────

type RiskRow = RiskRegisterState["risks"][number];

const risk = (overrides: Partial<RiskRow>): RiskRow => ({
  id: "rsk_1",
  title: "Laptop theft",
  status: "open",
  ownerUserId: "usr_1",
  treatment: "mitigate",
  reviewDueAt: days(60),
  ...overrides,
});

const registerSignals = (risks: readonly RiskRow[]) =>
  riskRegisterSignals({ workspaceId: "wsp_1", risks }, now);

const registerVersion = (risks: readonly RiskRow[]) => registerSignals(risks)[0]?.sourceVersion;

describe("risk register signals (9.9)", () => {
  test("no open risk: void", () => {
    expect(registerSignals([risk({ status: "closed" })]).map((draft) => draft.outcome)).toEqual([
      "void",
      "void",
      "void",
    ]);
  });

  test("every open risk complete: pass on RSK-09, RSK-11 and RSK-17, until the earliest review", () => {
    const drafts = registerSignals([
      risk({}),
      risk({ id: "rsk_2", treatment: "accept", reviewDueAt: days(30) }),
    ]);

    expect(drafts.map((draft) => [draft.scfControlId, draft.outcome, draft.evidenceCodes])).toEqual(
      [
        ["RSK-09", "pass", ["E-RSK-04"]],
        ["RSK-11", "pass", ["E-RSK-03"]],
        ["RSK-17", "pass", ["E-RSK-03"]],
      ],
    );
    expect(drafts[0]?.proof?.validUntil).toEqual(days(30));
    expect(drafts[0]?.proof?.details).toMatchObject({ treatments: { mitigate: 1, accept: 1 } });
  });

  test("a risk without an owner, a treatment or a current review date: fail naming it", () => {
    for (const gap of [
      risk({ ownerUserId: null }),
      risk({ treatment: "undecided" }),
      risk({ reviewDueAt: null }),
      risk({ reviewDueAt: days(-1) }),
    ]) {
      const [draft] = registerSignals([gap, risk({ id: "rsk_2", title: "Fine" })]);

      expect(draft).toMatchObject({ outcome: "fail", severity: "medium", fixBy: null });
      expect(draft?.proof?.summary).toContain("Laptop theft");
      expect(draft?.proof?.summary).not.toContain("Fine");
    }
  });

  test("the source version follows the open risks' ids, treatments and review dates", () => {
    expect(registerVersion([risk({})])).toBe(registerVersion([risk({ title: "Renamed" })]));
    expect(registerVersion([risk({})])).not.toBe(
      registerVersion([risk({ treatment: "transfer" })]),
    );
    expect(registerVersion([risk({})])).not.toBe(
      registerVersion([risk({ reviewDueAt: days(61) })]),
    );
  });
});

// ─── Risk acceptance ─────────────────────────────────────────────────────────────────────────

const acceptance = (expiresAt: Date, revokedAt: Date | null = null) => ({
  acceptance: {
    id: "rac_1",
    riskId: "rsk_1",
    acceptedById: "usr_1",
    note: "Compensated by MFA",
    expiresAt,
    revokedAt,
  },
  risk: { id: "rsk_1", title: "Legacy VPN" },
});

describe("risk acceptance signals (9.9)", () => {
  test("live: pass on GOV-04.2 and E-GOV-06, valid until it expires", () => {
    const [draft] = riskAcceptanceSignals(acceptance(days(90)), now);

    expect(draft).toMatchObject({
      scfControlId: "GOV-04.2",
      outcome: "pass",
      riskAcceptanceId: "rac_1",
      evidenceCodes: ["E-GOV-06"],
    });
    expect(draft?.proof?.validUntil).toEqual(days(90));
  });

  test("revoked or expired: void", () => {
    expect(riskAcceptanceSignals(acceptance(days(90), days(-1)), now)[0]?.outcome).toBe("void");
    expect(riskAcceptanceSignals(acceptance(now), now)[0]?.outcome).toBe("void");
  });
});
