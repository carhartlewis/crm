import { describe, expect, test } from "bun:test";
import { FRAMEWORKS } from "@comp/compliance/frameworks";
import { frameworkChoices } from "./framework-choices.ts";
import { pickedPolicyControls } from "./policies.ts";
import { policyTemplates, templateControls } from "./policy-templates.ts";
import type { Evidence, EvidenceControl, PolicyControl } from "./rows.ts";

const item = (code: string, name: string, overrides: Partial<Evidence> = {}): Evidence => ({
  id: `evd_${code}`,
  workspace_id: "ws",
  code,
  name,
  frequency: "yearly",
  owner_user_id: null,
  automation_paused_at: null,
  not_applicable_reason: null,
  status: "none",
  valid_until: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...overrides,
});

const link = (code: string, control_id: string): EvidenceControl => ({
  workspace_id: "ws",
  evidence_id: `evd_${code}`,
  control_id,
});

const policyLink = (
  policy_id: string,
  control_id: string,
  evidence_code: string | null,
): PolicyControl => ({ workspace_id: "ws", policy_id, control_id, evidence_code });

const evidence = [
  item("E-GOV-01.10", "Continuous Monitoring Policy"),
  item("E-GOV-01.2", "Access Control Policy"),
  item("E-GOV-01.1", "Security, Compliance & Resilience Governance Policy"),
  item("E-GOV-01.11", "Cryptographic Protections Policy", { not_applicable_reason: "No crypto" }),
  item("E-IAC-01", "User access review"),
];

const evidenceControls = [
  link("E-GOV-01.2", "ctl_iac01"),
  link("E-GOV-01.2", "ctl_gov04"),
  link("E-GOV-01.10", "ctl_mon01"),
];

describe("policy templates", () => {
  test("lists the policy items the workspace's frameworks ask for, in catalog order", () => {
    const templates = policyTemplates({
      evidence,
      evidenceControls,
      policies: [],
      policyControls: [],
    });

    expect(templates.map((template) => template.code)).toEqual([
      "E-GOV-01.1",
      "E-GOV-01.2",
      "E-GOV-01.10",
    ]);
    expect(templates[1]).toEqual({
      code: "E-GOV-01.2",
      name: "Access Control Policy",
      controlIds: ["ctl_gov04", "ctl_iac01"],
    });
  });

  test("leaves out an item an active policy already proves, but not an archived one's", () => {
    const rows = {
      evidence,
      evidenceControls,
      policyControls: [policyLink("pol_1", "ctl_iac01", "E-GOV-01.2")],
    };

    expect(
      policyTemplates({ ...rows, policies: [{ id: "pol_1", status: "published" }] }).map(
        (template) => template.code,
      ),
    ).toEqual(["E-GOV-01.1", "E-GOV-01.10"]);

    expect(
      policyTemplates({ ...rows, policies: [{ id: "pol_1", status: "archived" }] }).map(
        (template) => template.code,
      ),
    ).toContain("E-GOV-01.2");
  });

  test("the template's controls prove its item; controls picked by hand prove none", () => {
    const [, access] = policyTemplates({
      evidence,
      evidenceControls,
      policies: [],
      policyControls: [],
    });

    expect(templateControls(access, ["ctl_iac01", "ctl_extra"])).toEqual([
      { control_id: "ctl_iac01", evidence_code: "E-GOV-01.2" },
      { control_id: "ctl_extra", evidence_code: null },
    ]);
    expect(templateControls(undefined, ["ctl_iac01"])).toEqual([
      { control_id: "ctl_iac01", evidence_code: null },
    ]);
  });

  test("changing a policy's controls keeps the item each kept control proves", () => {
    const current = [
      policyLink("pol_1", "ctl_iac01", "E-GOV-01.2"),
      policyLink("pol_1", "ctl_gov04", "E-GOV-01.2"),
    ];

    expect(pickedPolicyControls(current, ["ctl_iac01", "ctl_new"])).toEqual([
      { control_id: "ctl_iac01", evidence_code: "E-GOV-01.2" },
      { control_id: "ctl_new", evidence_code: null },
    ]);
  });
});

describe("Settings → Frameworks", () => {
  test("offers every supported framework, wave 2 included, that the workspace hasn't adopted", () => {
    const keys = frameworkChoices(FRAMEWORKS, [{ key: "soc2" }]).map((entry) => entry.key);

    expect(keys).not.toContain("soc2");
    expect(keys).toEqual(
      expect.arrayContaining([
        "iso27001",
        "hipaa-security",
        "gdpr",
        "pci-dss",
        "nist-csf",
        "nist-800-53",
        "nist-800-171",
        "cmmc-l2",
        "cis-csc",
        "ccpa",
        "eu-ai-act",
        "dora",
        "nis2",
        "cyber-essentials",
        "iso27701",
        "iso42001",
      ]),
    );
    expect(keys).toHaveLength(FRAMEWORKS.length - 1);
  });
});
