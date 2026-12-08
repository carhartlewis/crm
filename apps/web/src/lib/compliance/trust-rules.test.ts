import { describe, expect, test } from "bun:test";
import type { TrustCenterContent, TrustCenterState } from "@comp/core/api";
import type { Control, Framework, TrustClaim } from "./rows.ts";
import {
  type ClaimState,
  claimState,
  frameworkClaims,
  listChanges,
  liveClaims,
  siteSummary,
} from "./trust-rules.ts";

const framework = (id: string, name: string, overrides: Partial<Framework> = {}): Framework => ({
  id,
  workspace_id: "ws",
  source: "catalog",
  release_id: "rel",
  key: id.replace("frm_", ""),
  fdis: [],
  name,
  description: null,
  score_unit: "criterion",
  profiles: [],
  status: "active",
  sort: 0,
  adopted_by_id: null,
  adopted_at: "2026-12-01T00:00:00Z",
  archived_at: null,
  ...overrides,
});

const control = (id: string, scf_id: string): Control => ({
  id,
  workspace_id: "ws",
  source: "catalog",
  release_id: "rel",
  scf_id,
  domain_code: scf_id.split("-")[0] ?? "",
  name: scf_id,
  weight: 5,
  cadence: null,
  edited_at: null,
  status: "implemented",
  not_applicable_reason: null,
  owner_user_id: null,
  notes: null,
  in_scope: true,
  state: "passing",
  evidence_status: "current",
  evidence_due_at: null,
  open_signals: 0,
  blocking_signals: 0,
  accepted_until: null,
  state_changed_at: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

const claim = (framework_id: string, control_id: string, eligible: boolean): TrustClaim => ({
  id: `tcl_${framework_id}_${control_id}`,
  workspace_id: "ws",
  framework_id,
  control_id,
  eligible,
  reason: eligible ? "passing" : "failing",
  updated_at: "2026-12-01T00:00:00Z",
});

const live: TrustCenterContent = {
  frameworks: [
    {
      framework_id: "frm_soc2",
      key: "soc2",
      name: "SOC 2",
      controls: [
        { control_id: "ctl_cry", scf_id: "CRY-07.1", name: "Encrypting Storage Media" },
        { control_id: "ctl_iac", scf_id: "IAC-15", name: "Password-Based Authentication" },
      ],
    },
    {
      framework_id: "frm_gdpr",
      key: "gdpr",
      name: "GDPR",
      controls: [
        { control_id: "ctl_iac", scf_id: "IAC-15", name: "Password-Based Authentication" },
      ],
    },
  ],
  subprocessors: [
    { vendor_id: "vnd_aws", name: "AWS", domain: "aws.amazon.com", logo: null, data_shared: [] },
    { vendor_id: "vnd_old", name: "Old CRM", domain: null, logo: null, data_shared: [] },
  ],
  policies: [{ policy_id: "pol_1", name: "Access control", published_at: "2026-12-01T00:00:00Z" }],
};

describe("trust claims against the published site", () => {
  const shownOnSite = liveClaims(live);

  test("a published claim is shown while eligible and lost once it is not", () => {
    expect(claimState(claim("frm_soc2", "ctl_cry", true), shownOnSite)).toBe("shown");
    expect(claimState(claim("frm_soc2", "ctl_cry", false), shownOnSite)).toBe("lost");
  });

  test("an unpublished claim waits for the next publish, or is not eligible", () => {
    expect(claimState(claim("frm_soc2", "ctl_end", true), shownOnSite)).toBe("eligible");
    expect(claimState(claim("frm_soc2", "ctl_end", false), shownOnSite)).toBe("ineligible");
  });

  test("a control shown under one framework is not shown under another", () => {
    expect(claimState(claim("frm_iso", "ctl_cry", true), shownOnSite)).toBe("eligible");
  });

  test("a site never published shows nothing", () => {
    expect(claimState(claim("frm_soc2", "ctl_cry", true), liveClaims(null))).toBe("eligible");
  });

  test("counts each framework's claims, lost first, then shown, eligible and the rest", () => {
    const [soc2, gdpr, ...rest] = frameworkClaims({
      frameworks: [
        framework("frm_gdpr", "GDPR", { status: "archived", sort: 1 }),
        framework("frm_soc2", "SOC 2", { sort: 0 }),
        framework("frm_hipaa", "HIPAA", { status: "archived", sort: 2 }),
      ],
      controls: [
        control("ctl_cry", "CRY-07.1"),
        control("ctl_iac", "IAC-15"),
        control("ctl_end", "END-07"),
        control("ctl_vpm", "VPM-08"),
      ],
      claims: [
        claim("frm_soc2", "ctl_vpm", false),
        claim("frm_soc2", "ctl_end", true),
        claim("frm_soc2", "ctl_iac", true),
        claim("frm_soc2", "ctl_cry", false),
        { ...claim("frm_gdpr", "ctl_iac", false), reason: "framework_archived" },
      ],
      live,
    });

    expect(soc2?.framework.id).toBe("frm_soc2");
    expect(soc2?.rows.map((row) => `${row.control?.scf_id}:${row.state}`)).toEqual([
      "CRY-07.1:lost",
      "IAC-15:shown",
      "END-07:eligible",
      "VPM-08:ineligible",
    ]);
    expect(soc2).toMatchObject({ eligible: 2, shown: 1, lost: 1 });

    // An archived framework stays while the site still shows it, its claims lost.
    expect(gdpr?.framework.id).toBe("frm_gdpr");
    expect(gdpr).toMatchObject({ eligible: 0, shown: 0, lost: 1 });

    // An archived framework the site never showed is left out.
    expect(rest).toEqual([]);
  });
});

describe("what a publish changes", () => {
  test("names the subprocessors a publish adds and takes off", () => {
    const next = [
      live.subprocessors[0],
      { vendor_id: "vnd_gh", name: "GitHub", domain: "github.com", logo: null, data_shared: [] },
    ].filter((entry) => entry !== undefined);

    const changes = listChanges(live.subprocessors, next, (entry) => entry.vendor_id);

    expect(changes.added.map((entry) => entry.name)).toEqual(["GitHub"]);
    expect(changes.removed.map((entry) => entry.name)).toEqual(["Old CRM"]);
  });
});

const state = (overrides: Partial<TrustCenterState>): TrustCenterState => ({
  status: "published",
  revision: 3,
  published_at: "2026-12-01T00:00:00Z",
  published_by_id: "usr_1",
  withdrawn_at: null,
  stale_at: null,
  live,
  ...overrides,
});

/** Synced claims in the given states, as one framework's rows. */
const claimRows = (...states: ClaimState[]) => [
  { rows: states.map((entry) => ({ state: entry })) },
];

describe("the site's state", () => {
  test("a published site is up to date until its claims, subprocessors or policies change", () => {
    expect(siteSummary(state({}), [])).toEqual({
      label: "Published revision 3 · up to date",
      stale: false,
    });
    expect(siteSummary(state({ stale_at: "2026-12-02T00:00:00Z" }), [])).toEqual({
      label: "Published revision 3 · changed since",
      stale: true,
    });
  });

  test("a synced claim that turned lost or eligible marks it changed before stale_at is read", () => {
    expect(siteSummary(state({}), claimRows("shown", "ineligible")).stale).toBe(false);
    expect(siteSummary(state({}), claimRows("shown", "lost"))).toEqual({
      label: "Published revision 3 · changed since",
      stale: true,
    });
    expect(siteSummary(state({}), claimRows("eligible")).stale).toBe(true);
  });

  test("a withdrawn or never published site has something to publish", () => {
    expect(siteSummary(state({ status: "withdrawn", live: null }), []).stale).toBe(true);
    expect(siteSummary(state({ status: "never_published", revision: 0, live: null }), [])).toEqual({
      label: "Not published",
      stale: true,
    });
  });
});
