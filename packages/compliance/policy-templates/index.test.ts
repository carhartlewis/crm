import { describe, expect, test } from "bun:test";
import { POLICY_FACTS } from "@comp/core/compliance";
import {
  fillTemplate,
  parseTemplate,
  POLICY_TEMPLATES,
  policyTemplate,
  TEMPLATE_PLACEHOLDERS,
  templatePlaceholders,
} from "./index.ts";

describe("the policy template set", () => {
  test("holds the common SOC 2 and ISO 27001 policies, each once", () => {
    expect(POLICY_TEMPLATES.map((template) => template.key).toSorted()).toEqual([
      "acceptable-use",
      "access-control",
      "asset-management",
      "backup",
      "business-continuity",
      "change-management",
      "data-classification",
      "encryption",
      "hr-security",
      "incident-response",
      "information-security",
      "logging-monitoring",
      "risk-management",
      "secure-development",
      "vendor-management",
    ]);
  });

  test("each body names exactly the facts it lists, and no other placeholder", () => {
    for (const template of POLICY_TEMPLATES) {
      const used = templatePlaceholders(template.body);

      expect({
        key: template.key,
        unknown: used.filter((name) => !TEMPLATE_PLACEHOLDERS.includes(name)),
      }).toEqual({
        key: template.key,
        unknown: [],
      });
      expect({
        key: template.key,
        facts: used.filter((name) => name !== "company").toSorted(),
      }).toEqual({
        key: template.key,
        facts: [...template.facts].toSorted(),
      });
      expect(template.body.startsWith(`# ${template.name}\n`)).toBe(true);
      expect(template.description.length).toBeGreaterThan(0);
    }
  });

  test("filled in, a template has no placeholder left and names the tools", () => {
    const template = policyTemplate("access-control");

    if (!template) throw new Error("access-control");

    const body = fillTemplate(template.body, { company: "Acme", identity_provider: "Okta" });

    expect(templatePlaceholders(body)).toEqual([]);
    expect(body).toContain("Okta is the identity provider of Acme.");
  });

  test("a placeholder without a value stays", () => {
    expect(fillTemplate("{{company}} uses {{code_host}}.", { company: "Acme" })).toBe(
      "Acme uses {{code_host}}.",
    );
  });

  test("the facts cover every fact a policy can name", () => {
    const covered = new Set(POLICY_TEMPLATES.flatMap((template) => template.facts));

    expect([...covered].toSorted()).toEqual([...POLICY_FACTS].toSorted());
  });

  test("each template serves the policy item of the SCF evidence request list it is", () => {
    expect(
      Object.fromEntries(POLICY_TEMPLATES.map((template) => [template.key, template.evidence])),
    ).toEqual({
      "information-security": ["E-GOV-01.1"],
      "access-control": ["E-GOV-01.16"],
      "acceptable-use": ["E-HRS-22"],
      "data-classification": ["E-GOV-01.12"],
      encryption: ["E-GOV-01.11"],
      "asset-management": ["E-GOV-01.3"],
      "hr-security": ["E-GOV-01.15"],
      "risk-management": ["E-GOV-01.26"],
      "vendor-management": ["E-GOV-01.31"],
      "change-management": ["E-GOV-01.6"],
      "secure-development": ["E-GOV-01.30"],
      "logging-monitoring": ["E-GOV-01.10"],
      "incident-response": ["E-GOV-01.17"],
      "business-continuity": ["E-GOV-01.4"],
      backup: ["E-GOV-01.4"],
    });
  });

  test("a file with an unknown fact, no evidence or no front matter is refused", () => {
    expect(() => parseTemplate("# Policy\n")).toThrow();
    expect(() =>
      parseTemplate(
        "---\nkey: x\nname: X\ndescription: D\nevidence: E-GOV-01.1\nfacts: vendor_type\n---\n# X\n",
      ),
    ).toThrow("Unknown policy facts: vendor_type.");
    expect(() => parseTemplate("---\nkey: x\nname: X\ndescription: D\nfacts:\n---\n# X\n")).toThrow(
      "A policy template names the evidence it serves.",
    );
    expect(() =>
      parseTemplate("---\nkey: x\nname: X\ndescription: D\nevidence: GOV-01\n---\n# X\n"),
    ).toThrow("Unknown evidence codes: GOV-01.");
    expect(policyTemplate("missing")).toBeNull();
  });
});
