import { describe, expect, test } from "bun:test";
import {
  acceptanceEnd,
  type FindingFacet,
  findingFacets,
  findingRank,
  activeLinks,
  findingFixBy,
  findingHistory,
  isLinkTarget,
  isOpenFinding,
  linksBySource,
  openFindingCounts,
  showFindingsTab,
  withEvidence,
  withLink,
  withoutLink,
  withPicked,
  wontFixNeedsAcceptance,
} from "./finding-rules.ts";
import type { SourceControlLink, VendorFinding } from "./rows.ts";

const NOW = new Date("2026-12-03T12:00:00Z");

const finding = (overrides: Partial<VendorFinding> = {}): VendorFinding => ({
  id: "vfd_1",
  workspace_id: "ws",
  vendor_id: "vnd_aws",
  connection_id: "cnx_1",
  fingerprint: "f1",
  provider: "aws",
  account_key: "123456789012",
  region: "eu-west-1",
  check_id: "s3_bucket_public_access_block",
  check_title: "S3 bucket blocks public access",
  service: "s3",
  resource_id: "arn:aws:s3:::invoices",
  resource_kind: "bucket",
  severity: "critical",
  status: "open",
  resolved_by: null,
  suppressed: false,
  suppression_reason: null,
  verified_absent: false,
  verified_at: null,
  verified_scan_id: null,
  fix_applied_at: null,
  first_found_at: "2026-11-02T00:00:00.000Z",
  last_seen_at: "2026-11-20T00:00:00.000Z",
  last_scan_id: "vsc_2",
  risk_id: null,
  created_at: "2026-11-02T00:00:00.000Z",
  updated_at: "2026-11-20T00:00:00.000Z",
  ...overrides,
});

const link = (overrides: Partial<SourceControlLink> = {}): SourceControlLink => ({
  workspace_id: "ws",
  source_kind: "vendor_finding",
  source_id: "vfd_1",
  scf_control_id: "IAC-02",
  linked_by: "jev",
  confidence: 0.8,
  evidence_code: null,
  removed_at: null,
  created_at: "2026-11-02T00:00:00Z",
  updated_at: "2026-11-02T00:00:00Z",
  ...overrides,
});

describe("open findings", () => {
  test("open and in progress count; suppressed, resolved and closed findings don't", () => {
    expect(isOpenFinding(finding())).toBe(true);
    expect(isOpenFinding(finding({ status: "in_progress" }))).toBe(true);
    expect(isOpenFinding(finding({ suppressed: true }))).toBe(false);
    expect(isOpenFinding(finding({ status: "resolved" }))).toBe(false);
    expect(isOpenFinding(finding({ status: "wont_fix" }))).toBe(false);
  });

  test("the list counts each vendor's open findings", () => {
    const counts = openFindingCounts([
      finding(),
      finding({ id: "vfd_2" }),
      finding({ id: "vfd_3", status: "false_positive" }),
      finding({ id: "vfd_4", vendor_id: "vnd_gh" }),
    ]);

    expect(counts.get("vnd_aws")).toBe(2);
    expect(counts.get("vnd_gh")).toBe(1);
  });

  test("the findings tab shows for a vendor that scans or already has findings", () => {
    expect(showFindingsTab(true, 0)).toBe(true);
    expect(showFindingsTab(false, 3)).toBe(true);
    expect(showFindingsTab(false, 0)).toBe(false);
  });
});

describe("fix-by (spec 9.1.6)", () => {
  test("a failing finding is due its severity's SLA after it was first found", () => {
    expect(findingFixBy(finding(), null, NOW)).toBe("2026-11-09T00:00:00.000Z");
    expect(findingFixBy(finding({ severity: "high" }), null, NOW)).toBe("2026-12-02T00:00:00.000Z");
    expect(findingFixBy(finding({ severity: "low" }), null, NOW)).toBeNull();
  });

  test("a person's resolve is not proof: the fix-by stays until a scan verifies it", () => {
    expect(findingFixBy(finding({ status: "resolved" }), null, NOW)).toBe(
      "2026-11-09T00:00:00.000Z",
    );
    expect(findingFixBy(finding({ status: "resolved", verified_absent: true }), null, NOW)).toBe(
      null,
    );
  });

  test("suppressed and false positive findings are void", () => {
    expect(findingFixBy(finding({ suppressed: true }), null, NOW)).toBeNull();
    expect(findingFixBy(finding({ status: "false_positive" }), null, NOW)).toBeNull();
  });

  test("won't fix on high or critical: nothing due while accepted, expiry plus 7 days after", () => {
    const wontFix = finding({ status: "wont_fix", risk_id: "rsk_1" });

    expect(findingFixBy(wontFix, "2027-01-01T00:00:00.000Z", NOW)).toBeNull();
    expect(findingFixBy(wontFix, "2026-12-01T00:00:00.000Z", NOW)).toBe("2026-12-08T00:00:00.000Z");
    expect(findingFixBy(finding({ status: "wont_fix", severity: "medium" }), null, NOW)).toBeNull();
  });

  test("won't fix needs an acceptance on high and critical", () => {
    expect(wontFixNeedsAcceptance("critical")).toBe(true);
    expect(wontFixNeedsAcceptance("high")).toBe(true);
    expect(wontFixNeedsAcceptance("medium")).toBe(false);
  });
});

/** An acceptance of `rsk_1`. */
const acceptance = (created_at: string, expires_at: string, revoked_at: string | null = null) => ({
  risk_id: "rsk_1",
  created_at,
  expires_at,
  revoked_at,
});

describe("acceptance end", () => {
  test("the latest acceptance of the finding's risk ends at its revoke, else its expiry", () => {
    const acceptances = [
      acceptance("2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z"),
      acceptance("2026-07-01T00:00:00Z", "2027-01-01T00:00:00Z"),
    ];

    expect(acceptanceEnd(acceptances, "rsk_1")).toBe("2027-01-01T00:00:00Z");
    expect(
      acceptanceEnd(
        [
          ...acceptances,
          acceptance("2026-08-01T00:00:00Z", "2027-02-01T00:00:00Z", "2026-09-01T00:00:00Z"),
        ],
        "rsk_1",
      ),
    ).toBe("2026-09-01T00:00:00Z");
  });

  test("no risk or no acceptance gives none", () => {
    expect(acceptanceEnd([], "rsk_1")).toBeNull();
    expect(
      acceptanceEnd([acceptance("2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z")], null),
    ).toBeNull();
  });
});

describe("the findings tab", () => {
  const rows = [
    finding({ id: "vfd_low", severity: "low" }),
    finding({ id: "vfd_closed", status: "resolved" }),
    finding({ id: "vfd_crit" }),
    finding({ id: "vfd_other", vendor_id: "vnd_other" }),
  ];

  const links = linksBySource(
    [link({ source_id: "vfd_low", scf_control_id: "VPM-06" }), link({ source_id: "vfd_crit" })],
    "vendor_finding",
  );

  const linksOf = (id: string) => links.get(id) ?? [];

  const mine = rows.filter((row) => row.vendor_id === "vnd_aws");

  test("open findings first, worst first", () => {
    const shown = mine.toSorted((left, right) =>
      findingRank(left).localeCompare(findingRank(right)),
    );

    expect(shown.map((row) => row.id)).toEqual(["vfd_crit", "vfd_low", "vfd_closed"]);
  });

  test("facets: severity, status and linked control", () => {
    const facets = findingFacets(linksOf);

    const by = (facet: FindingFacet, value: string) =>
      mine.flatMap((row) => {
        const values = facets[facet](row);
        const has = Array.isArray(values) ? values.includes(value) : values === value;

        return has ? [row.id] : [];
      });

    expect(by("severity", "low")).toEqual(["vfd_low"]);
    expect(by("status", "resolved")).toEqual(["vfd_closed"]);
    expect(by("control", "VPM-06")).toEqual(["vfd_low"]);
  });

  test("history: found, last seen, fix applied, then the full scan that confirmed it", () => {
    const fixed = finding({
      fix_applied_at: "2026-11-18T00:00:00.000Z",
      verified_absent: true,
      verified_at: "2026-11-20T00:00:00.000Z",
      verified_scan_id: "vsc_3",
    });

    expect(
      findingHistory(fixed, [{ id: "vsc_3", coverage: "full", finished_at: null }]).map(
        (entry) => entry.text,
      ),
    ).toEqual(["Found by a scan", "Fix applied", "A full scan confirmed the fix"]);

    expect(findingHistory(finding(), []).map((entry) => entry.text)).toEqual([
      "Found by a scan",
      "Last seen by a scan",
    ]);
  });
});

describe("control links (spec 9.1.6)", () => {
  test("a removed link is not active, and other sources' links are left out", () => {
    const rows = [
      link({ scf_control_id: "VPM-06" }),
      link({ scf_control_id: "IAC-02", removed_at: "2026-11-03T00:00:00Z" }),
      link({ source_id: "vfd_2", scf_control_id: "CRY-05" }),
      link({ source_kind: "vendor_requirement", scf_control_id: "TPM-05" }),
    ];

    expect(activeLinks(rows, "vendor_finding", "vfd_1").map((row) => row.scf_control_id)).toEqual([
      "VPM-06",
    ]);
  });

  test("only catalog controls and items are link targets: the API checks links against SCF", () => {
    const controls = [
      { scf_id: "IAC-02", source: "catalog" },
      { scf_id: "CUSTOM-1", source: "custom" },
    ];

    const items = [
      { code: "E-IAC-01", source: "catalog" },
      { code: "E-IAC-C1", source: "custom" },
    ];

    expect(controls.filter(isLinkTarget)).toEqual([{ scf_id: "IAC-02", source: "catalog" }]);
    expect(items.filter(isLinkTarget)).toEqual([{ code: "E-IAC-01", source: "catalog" }]);
  });

  const iac = { scf_control_id: "IAC-02", evidence_code: "E-IAC-01" };
  const vpm = { scf_control_id: "VPM-06", evidence_code: "E-VPM-09" };
  const current = [iac, vpm];

  test("add, remove and change the evidence item, keeping the other links as they are", () => {
    expect(withLink(current, "CRY-05")).toEqual([
      ...current,
      { scf_control_id: "CRY-05", evidence_code: null },
    ]);
    expect(withLink(current, "IAC-02")).toEqual(current);
    expect(withoutLink(current, "IAC-02")).toEqual([vpm]);
    expect(withEvidence(current, "VPM-06", null)).toEqual([
      iac,
      { scf_control_id: "VPM-06", evidence_code: null },
    ]);
  });

  test("the picker keeps links it can't show, and adds and drops the ones it can", () => {
    // VPM-06 is outside the workspace's frameworks: the picker never lists it.
    const pickable = new Set(["IAC-02", "CRY-05"]);

    expect(withPicked(current, pickable, ["CRY-05"])).toEqual([
      { scf_control_id: "VPM-06", evidence_code: "E-VPM-09" },
      { scf_control_id: "CRY-05", evidence_code: null },
    ]);

    expect(withPicked(current, pickable, ["IAC-02"])).toEqual(current);
  });
});
