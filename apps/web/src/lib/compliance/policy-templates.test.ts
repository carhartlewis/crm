import { describe, expect, test } from "bun:test";
import { FRAMEWORKS } from "@comp/compliance/frameworks";
import { frameworkChoices } from "./framework-choices.ts";
import { POLICY_TEMPLATES } from "@comp/compliance/policy-templates";
import { pickedPolicyControls } from "./policies.ts";
import {
  templateChoices,
  templateControls,
  templatedName,
  templateLinks,
} from "./policy-templates.ts";
import type { Evidence, EvidenceControl, PolicyControl } from "./rows.ts";

const policyLink = (
  policy_id: string,
  control_id: string,
  evidence_code: string | null,
): PolicyControl => ({ workspace_id: "ws", policy_id, control_id, evidence_code });

const item = (code: string, overrides: Partial<Evidence> = {}): Evidence => ({
  id: `evd_${code}`,
  workspace_id: "ws",
  source: "catalog",
  code,
  name: code,
  frequency: "yearly",
  edited_at: null,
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

const templates = [
  {
    key: "information-security",
    name: "Information Security Policy",
    description: "",
    evidence: ["E-GOV-01.1"],
    facts: [],
  },
  {
    key: "access-control",
    name: "Access Control Policy",
    description: "",
    evidence: ["E-GOV-01.16"],
    facts: [],
  },
  { key: "backup", name: "Backup Policy", description: "", evidence: ["E-GOV-01.4"], facts: [] },
  {
    key: "encryption",
    name: "Encryption Policy",
    description: "",
    evidence: ["E-GOV-01.11"],
    facts: [],
  },
] as const;

const rows = {
  evidence: [
    item("E-GOV-01.1"),
    item("E-GOV-01.16"),
    item("E-GOV-01.4"),
    item("E-GOV-01.11", { not_applicable_reason: "No cryptography in scope" }),
  ],
  evidenceControls: [
    link("E-GOV-01.16", "ctl_iac01"),
    link("E-GOV-01.16", "ctl_gov04"),
    link("E-GOV-01.1", "ctl_gov04"),
    link("E-GOV-01.4", "ctl_bcd01"),
  ],
};

describe("policy templates", () => {
  test("offers, in catalog order, the templates the frameworks ask for whose name no active policy has", () => {
    expect(
      templateChoices(
        templates,
        [
          { name: " access control policy ", status: "published" },
          { name: "Backup Policy", status: "archived" },
        ],
        rows,
      ).map((template) => template.key),
    ).toEqual(["information-security", "backup"]);

    // An item that is not applicable, or that no framework asks for, offers no template.
    expect(templateChoices(templates, [], rows).map((template) => template.key)).toEqual([
      "information-security",
      "access-control",
      "backup",
    ]);
    expect(templateChoices(templates, [], { evidence: [] })).toEqual([]);
  });

  test("the set holds the 15 Markdown templates the API serves, each asked for by its item", () => {
    expect(POLICY_TEMPLATES).toHaveLength(15);

    const every = {
      evidence: POLICY_TEMPLATES.flatMap((template) => template.evidence.map((code) => item(code))),
    };

    expect(templateChoices(POLICY_TEMPLATES, [], every).map((template) => template.key)).toEqual(
      POLICY_TEMPLATES.map((template) => template.key),
    );
  });

  test("picking a template links the controls its item proves, with the item as evidence code", () => {
    const access = templateLinks(templates[1], rows);

    expect(access.controlIds).toEqual(["ctl_gov04", "ctl_iac01"]);
    expect(templateControls(access, ["ctl_iac01", "ctl_extra"])).toEqual([
      { control_id: "ctl_iac01", evidence_code: "E-GOV-01.16" },
      { control_id: "ctl_extra", evidence_code: null },
    ]);

    // No template, or one whose item is not applicable, links nothing.
    expect(templateLinks(undefined, rows).controlIds).toEqual([]);
    expect(templateLinks(templates[3], rows).controlIds).toEqual([]);
    expect(templateControls(templateLinks(undefined, rows), ["ctl_iac01"])).toEqual([
      { control_id: "ctl_iac01", evidence_code: null },
    ]);
  });

  test("picking a template names the policy unless the member typed a name", () => {
    const [security, access] = templates;

    expect(templatedName("", undefined, access)).toBe("Access Control Policy");
    expect(templatedName("Access Control Policy", access, security)).toBe(
      "Information Security Policy",
    );
    expect(templatedName("Our own name", access, security)).toBe("Our own name");
    expect(templatedName("Access Control Policy", access, undefined)).toBe("");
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

  test("a custom framework takes no catalog choice away (ADR 0067)", () => {
    const keys = frameworkChoices(FRAMEWORKS, [{ key: "custom-acme-standard" }, { key: "gdpr" }]);

    expect(keys.map((entry) => entry.key)).not.toContain("gdpr");
    expect(keys).toHaveLength(FRAMEWORKS.length - 1);
  });
});
