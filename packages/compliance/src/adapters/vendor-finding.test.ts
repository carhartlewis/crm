import { describe, expect, test } from "bun:test";
import type { HubEvent } from "@comp/core/events";
import { addDays } from "../state.ts";
import { planCustomerRequirement, planReconnect, planVendorReview, type TaskOp } from "../tasks.ts";
import {
  ADAPTER_TASK_RULES,
  FINDING_FALLBACK,
  findingLinkText,
  LINK_ADAPTERS,
  LINK_ON_EVENTS,
  linkAdaptersOn,
  TASK_EVENTS,
  type VendorFindingState,
  vendorAdapter,
  vendorFindingSignals,
  type VendorRequirementState,
  vendorRequirementSignals,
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

const firstFoundAt = new Date("2026-11-02T08:00:00.000Z");

const finding = (
  overrides: Partial<VendorFindingState["finding"]> = {},
  acceptance: VendorFindingState["acceptance"] = null,
): VendorFindingState => ({
  finding: {
    id: "vfd_1",
    provider: "aws",
    accountKey: "123456789012",
    region: "global",
    checkId: "s3_bucket_public_access_block",
    checkTitle: "S3 bucket has a public access block",
    service: "s3",
    resourceId: "arn:aws:s3:::invoices",
    resourceKind: "AwsS3Bucket",
    severity: "critical",
    status: "open",
    resolvedBy: null,
    suppressed: false,
    verifiedAbsent: false,
    verifiedAt: null,
    verifiedScanId: null,
    fixAppliedAt: null,
    firstFoundAt,
    ...overrides,
  },
  acceptance,
});

const only = (state: VendorFindingState) => {
  const drafts = vendorFindingSignals(state, now);

  expect(drafts).toHaveLength(1);

  // Jev adapters take their controls from source links.
  expect(drafts[0]?.scfControlId).toBeUndefined();

  return drafts[0];
};

describe("vendor_finding signals (9.1.6)", () => {
  test("suppressed and false positive findings are void", () => {
    expect(only(finding({ suppressed: true }))).toMatchObject({ outcome: "void" });
    expect(only(finding({ status: "false_positive" }))).toMatchObject({ outcome: "void" });
  });

  test("open, in progress and a person's close fail with the severity's SLA", () => {
    for (const status of ["open", "in_progress"] as const) {
      expect(only(finding({ status }))).toMatchObject({
        outcome: "fail",
        severity: "critical",
        fixBy: addDays(firstFoundAt, 7),
        proof: null,
      });
    }

    // A person's close is not proof: only a scan sets verified_absent.
    expect(only(finding({ status: "resolved", resolvedBy: "member" }))).toMatchObject({
      outcome: "fail",
    });
    expect(only(finding({ severity: "high" }))?.fixBy).toEqual(addDays(firstFoundAt, 30));
    expect(only(finding({ severity: "medium" }))?.fixBy).toEqual(addDays(firstFoundAt, 90));
    expect(only(finding({ severity: "low" }))?.fixBy).toBeNull();
  });

  test("a verified fix passes with one fix proof per verification", () => {
    const verifiedAt = new Date("2026-11-20T09:30:00.000Z");

    const draft = only(
      finding({
        status: "resolved",
        resolvedBy: "not_found",
        verifiedAbsent: true,
        verifiedAt,
        verifiedScanId: "vsc_2",
      }),
    );

    expect(draft).toMatchObject({
      outcome: "pass",
      severity: null,
      fixBy: null,
      sourceVersion: "verified:2026-11-20T09:30:00.000Z",
    });
    expect(draft?.proof?.summary).toBe(
      "AWS check s3_bucket_public_access_block failed on arn:aws:s3:::invoices from 2 Nov 2026. A full scan on 20 Nov 2026 confirms the fix.",
    );
    expect(draft?.proof?.details).toEqual({
      findingId: "vfd_1",
      checkId: "s3_bucket_public_access_block",
      resourceId: "arn:aws:s3:::invoices",
      firstFoundAt: "2026-11-02T08:00:00.000Z",
      fixAppliedAt: null,
      verifiedAt: "2026-11-20T09:30:00.000Z",
      scanId: "vsc_2",
      before: "FAIL",
      after: "PASS",
    });
  });

  test("wont_fix on medium or low is accepted; on high it needs a live acceptance", () => {
    expect(only(finding({ status: "wont_fix", severity: "medium" }))).toMatchObject({
      outcome: "accepted",
      severity: "medium",
    });

    const live = { id: "rac_1", expiresAt: days(90), revokedAt: null };

    expect(only(finding({ status: "wont_fix", severity: "high" }, live))).toMatchObject({
      outcome: "accepted",
      riskAcceptanceId: "rac_1",
      fixBy: null,
    });

    const expired = { id: "rac_1", expiresAt: days(-1), revokedAt: null };

    expect(only(finding({ status: "wont_fix", severity: "high" }, expired))).toMatchObject({
      outcome: "fail",
      severity: "high",
      fixBy: days(6),
      riskAcceptanceId: null,
    });

    const revoked = { id: "rac_1", expiresAt: days(90), revokedAt: days(-2) };

    expect(only(finding({ status: "wont_fix", severity: "critical" }, revoked))).toMatchObject({
      outcome: "fail",
      fixBy: days(5),
    });
  });

  test("a reopened finding fails again, so its fix proof's version is gone", () => {
    expect(only(finding({ status: "open", verifiedAbsent: false }))?.sourceVersion).toMatch(
      /^fail:/,
    );
  });
});

describe("vendor_finding links", () => {
  test("Jev links on vendor_finding.found with the VPM-06 fallback and E-VPM-09", () => {
    const { links } = LINK_ADAPTERS.vendor_finding;

    expect(links.by).toBe("jev");

    if (links.by !== "jev") return;

    expect(links.linkOn).toEqual(["vendor_finding.found"]);
    expect(links.fallback).toBe(FINDING_FALLBACK.control);
    expect(links.fallbackEvidenceCode).toBe("E-VPM-09");
    expect(links.linkKey(finding())).toBe("aws:s3_bucket_public_access_block");
  });

  test("Jev reads the check, never the account or the resource", () => {
    const text = findingLinkText(finding());

    expect(text).toContain("s3 bucket public access block");
    expect(text).toContain("AwsS3Bucket");
    expect(text).not.toContain("invoices");
    expect(text).not.toContain("123456789012");
  });

  test("the control-link listener's events come from the adapters' linkOn", () => {
    expect([...LINK_ON_EVENTS].toSorted()).toEqual([
      "pentest_finding.found",
      "vendor_document.analyzed",
      "vendor_finding.found",
    ]);
    expect(linkAdaptersOn("vendor_finding.found").map((adapter) => adapter.kind)).toEqual([
      "vendor_finding",
    ]);
  });

  test("finding events name the finding; scans and acceptances go through lookups", () => {
    const adapter = LINK_ADAPTERS.vendor_finding;

    expect(adapter.sourcesOf(event("vendor_finding.found", "vfd_1", { severity: "high" }))).toEqual(
      ["vfd_1"],
    );
    expect(
      adapter.sourcesOf(event("control_link.changed", "vfd_1", { sourceKind: "vendor_finding" })),
    ).toEqual(["vfd_1"]);
    expect(
      adapter.sourcesOf(
        event("control_link.changed", "vrq_1", { sourceKind: "vendor_requirement" }),
      ),
    ).toEqual([]);
    expect(adapter.related).toEqual({
      "vendor_scan.completed": "scan_findings",
      "risk.accepted": "risk_findings",
      "risk_acceptance.expired": "risk_findings",
    });
  });
});

const requirement = (
  overrides: Partial<VendorRequirementState["requirement"]> = {},
): VendorRequirementState => ({
  requirement: {
    id: "vrq_1",
    vendorId: "vnd_1",
    vendorDocumentId: "vdc_1",
    vendorName: "Acme Cloud",
    text: "Customers restrict access to their tenant to authorised users.",
    status: "open",
    decidedById: null,
    decidedAt: null,
    ...overrides,
  },
});

describe("vendor_requirement signals (9.3)", () => {
  test("open fails at medium with no fix-by date, so it never blocks", () => {
    expect(vendorRequirementSignals(requirement())).toEqual([
      {
        outcome: "fail",
        severity: "medium",
        fixBy: null,
        riskAcceptanceId: null,
        proof: null,
        sourceVersion: "open",
      },
    ]);
  });

  test("met passes with the member's decision; not applicable is void", () => {
    const decidedAt = days(-1);

    const [met] = vendorRequirementSignals(
      requirement({ status: "met", decidedById: "usr_1", decidedAt }),
    );

    expect(met).toMatchObject({ outcome: "pass", sourceVersion: `met:${decidedAt.toISOString()}` });
    expect(met?.proof?.details).toMatchObject({ requirementId: "vrq_1", decidedById: "usr_1" });
    expect(vendorRequirementSignals(requirement({ status: "not_applicable" }))[0]).toMatchObject({
      outcome: "void",
    });
  });

  test("no fallback: an unlinked requirement asks a member", () => {
    const { links } = LINK_ADAPTERS.vendor_requirement;

    expect(links.by === "jev" && links.fallback).toBeNull();

    // The same duty in two reports is one Jev answer.
    if (links.by !== "jev") return;

    expect(links.linkKey(requirement({ text: "  Customers   restrict access. " }))).toBe(
      links.linkKey(requirement({ text: "customers restrict access." })),
    );
  });
});

describe("vendor report events reach the vendor (9.3)", () => {
  test("report events go through the document's vendor", () => {
    expect(
      vendorAdapter.sourcesOf(event("vendor_document.expired", "vdc_1", { kind: "soc2_type2" })),
    ).toEqual([]);
    expect(vendorAdapter.related?.["vendor_document.analyzed"]).toBe("document_vendor");
    expect(vendorAdapter.events).toContain("vendor_document.expiring");
  });

  test("the tasks listener gets the Reconnect and customer requirement events", () => {
    for (const type of [
      "vendor.connection_lost",
      "vendor.connected",
      "vendor.disconnected",
      "vendor_requirement.decided",
      "vendor_document.expiring",
    ] as const) {
      expect(TASK_EVENTS).toContain(type);
    }

    expect(ADAPTER_TASK_RULES.find((rule) => rule.id === "reconnect")?.prefix).toBe("connection");
  });
});

const ensured = (ops: readonly TaskOp[]) =>
  ops.flatMap((op) => (op.op === "ensure" ? [op.task] : []));

const closed = (ops: readonly TaskOp[]) =>
  ops.flatMap((op) => (op.op === "close" ? [op.subjectRef] : []));

describe("Reconnect (8.4.1)", () => {
  const lost = {
    vendorId: "vnd_1",
    vendorName: "AWS",
    status: "needs_reconnect" as const,
    userId: null,
    updatedAt: now,
  };

  test("a lost connection opens one task for the vendor owner, due in 7 days", () => {
    const [task] = ensured(
      planReconnect({
        connectionId: "cnx_1",
        connection: lost,
        vendorOwnerUserId: "usr_vendor",
        workspaceOwnerUserId: "usr_owner",
      }),
    );

    expect(task).toMatchObject({
      rule: "reconnect",
      subjectRef: "connection:cnx_1",
      title: "Reconnect AWS",
      assigneeUserId: "usr_vendor",
      dueAt: days(7),
      links: { vendorId: "vnd_1" },
    });
  });

  test("a personal connection's member takes it; else the workspace owner", () => {
    expect(
      ensured(
        planReconnect({
          connectionId: "cnx_1",
          connection: { ...lost, userId: "usr_member" },
          vendorOwnerUserId: "usr_vendor",
          workspaceOwnerUserId: "usr_owner",
        }),
      )[0]?.assigneeUserId,
    ).toBe("usr_member");
    expect(
      ensured(
        planReconnect({
          connectionId: "cnx_1",
          connection: lost,
          vendorOwnerUserId: null,
          workspaceOwnerUserId: "usr_owner",
        }),
      )[0]?.assigneeUserId,
    ).toBe("usr_owner");
  });

  test("a reconnect or a disconnect closes it", () => {
    const base = { connectionId: "cnx_1", vendorOwnerUserId: null, workspaceOwnerUserId: null };

    expect(closed(planReconnect({ ...base, connection: { ...lost, status: "active" } }))).toEqual([
      "connection:cnx_1",
    ]);
    expect(closed(planReconnect({ ...base, connection: null }))).toEqual(["connection:cnx_1"]);
  });
});

describe("Customer requirement (8.4.1)", () => {
  const open = {
    text: "Customers review the access of their users every quarter.",
    status: "open" as const,
    vendorId: "vnd_1",
    vendorName: "Acme Cloud",
    createdAt: now,
  };

  test("an open requirement goes to its linked control's owner, due in 30 days", () => {
    const [task] = ensured(
      planCustomerRequirement({
        requirementId: "vrq_1",
        requirement: open,
        control: { id: "ctl_1", ownerUserId: "usr_control" },
        vendorOwnerUserId: "usr_vendor",
        workspaceOwnerUserId: "usr_owner",
      }),
    );

    expect(task).toMatchObject({
      subjectRef: "vendor_requirement:vrq_1",
      assigneeUserId: "usr_control",
      dueAt: days(30),
      links: { vendorId: "vnd_1", controlId: "ctl_1" },
    });
  });

  test("met or not applicable closes it", () => {
    for (const status of ["met", "not_applicable"] as const) {
      expect(
        closed(
          planCustomerRequirement({
            requirementId: "vrq_1",
            requirement: { ...open, status },
            control: null,
            vendorOwnerUserId: null,
            workspaceOwnerUserId: null,
          }),
        ),
      ).toEqual(["vendor_requirement:vrq_1"]);
    }
  });
});

describe("Vendor report (8.4.1, 9.3)", () => {
  const vendor = {
    id: "vnd_1",
    name: "Acme Cloud",
    status: "approved" as const,
    ownerUserId: "usr_vendor",
    reviewDueAt: days(200),
  };

  test("a report that expires within 30 days asks for a new one", () => {
    const [task] = ensured(
      planVendorReview(
        {
          trigger: "report_expiring",
          vendor,
          report: { kind: "soc2_type2", validUntil: days(30), acceptableUntil: days(30) },
          workspaceOwnerUserId: null,
        },
        now,
      ),
    );

    expect(task).toMatchObject({
      subjectRef: "vendor_report:vnd_1",
      title: "Request a new SOC 2 report from Acme Cloud",
      assigneeUserId: "usr_vendor",
      dueAt: days(30),
    });
  });

  test("a read report that gives an acceptable current report closes it", () => {
    expect(
      closed(
        planVendorReview(
          {
            trigger: "report_analyzed",
            vendor,
            report: { kind: "soc2_type2", validUntil: days(365), acceptableUntil: days(365) },
            workspaceOwnerUserId: null,
          },
          now,
        ),
      ),
    ).toEqual(["vendor_report:vnd_1"]);
  });

  test("a read report with a qualified opinion keeps it open but opens nothing new", () => {
    expect(
      planVendorReview(
        {
          trigger: "report_analyzed",
          vendor,
          report: { kind: "soc2_type2", validUntil: days(365), acceptableUntil: null },
          workspaceOwnerUserId: null,
        },
        now,
      ),
    ).toEqual([]);
  });
});
