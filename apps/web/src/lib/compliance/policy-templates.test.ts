import { describe, expect, test } from "bun:test";
import { FRAMEWORKS } from "@comp/compliance/frameworks";
import { frameworkChoices } from "./framework-choices.ts";
import { POLICY_TEMPLATES } from "@comp/compliance/policy-templates";
import { pickedPolicyControls } from "./policies.ts";
import { templateChoices, templatedName } from "./policy-templates.ts";
import type { PolicyControl } from "./rows.ts";

const policyLink = (
  policy_id: string,
  control_id: string,
  evidence_code: string | null,
): PolicyControl => ({ workspace_id: "ws", policy_id, control_id, evidence_code });

const templates = [
  { key: "information-security", name: "Information Security Policy", description: "", facts: [] },
  { key: "access-control", name: "Access Control Policy", description: "", facts: [] },
  { key: "backup", name: "Backup Policy", description: "", facts: [] },
] as const;

describe("policy templates", () => {
  test("offers every template in catalog order whose name no active policy has", () => {
    expect(
      templateChoices(templates, [
        { name: " access control policy ", status: "published" },
        { name: "Backup Policy", status: "archived" },
      ]).map((template) => template.key),
    ).toEqual(["information-security", "backup"]);
    expect(templateChoices(templates, [])).toHaveLength(3);
  });

  test("the set holds the 15 Markdown templates the API serves", () => {
    expect(POLICY_TEMPLATES).toHaveLength(15);
    expect(templateChoices(POLICY_TEMPLATES, []).map((template) => template.key)).toEqual(
      POLICY_TEMPLATES.map((template) => template.key),
    );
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
});
