// oxlint-disable-next-line typescript/triple-slash-reference -- Markdown imports have no ambient types in the packages that compile this module, so the declaration travels with its one importer.
/// <reference path="./markdown.d.ts" />
import { isOneOf, POLICY_FACTS, type PolicyFact } from "@comp/core/compliance";
import acceptableUse from "./acceptable-use.md" with { type: "text" };
import accessControl from "./access-control.md" with { type: "text" };
import assetManagement from "./asset-management.md" with { type: "text" };
import backup from "./backup.md" with { type: "text" };
import businessContinuity from "./business-continuity.md" with { type: "text" };
import changeManagement from "./change-management.md" with { type: "text" };
import dataClassification from "./data-classification.md" with { type: "text" };
import encryption from "./encryption.md" with { type: "text" };
import hrSecurity from "./hr-security.md" with { type: "text" };
import incidentResponse from "./incident-response.md" with { type: "text" };
import informationSecurity from "./information-security.md" with { type: "text" };
import loggingMonitoring from "./logging-monitoring.md" with { type: "text" };
import riskManagement from "./risk-management.md" with { type: "text" };
import secureDevelopment from "./secure-development.md" with { type: "text" };
import vendorManagement from "./vendor-management.md" with { type: "text" };

/**
 * The policy template set (spec 13, phase 3): the policies SOC 2 and ISO 27001 audits expect, as
 * Markdown. Each file starts with its key, name, description, the evidence request list items it
 * serves (such as `E-GOV-01.16`, so a published policy made from it proves them, spec 9.8) and
 * the facts its text uses (spec 9.4). The body names the company as `{{company}}` and each tool fact as `{{<fact>}}`, such as
 * `{{identity_provider}}`. The `draft-policy` skill fills them in and saves the draft with the
 * facts it chose, so drift detection can compare them with the tools in use.
 */

export interface PolicyTemplate {
  /** Kebab case, such as `access-control`. */
  readonly key: string;
  readonly name: string;
  readonly description: string;
  /** The ERL items a policy made from it proves, such as `E-GOV-01.16`; at least one. */
  readonly evidence: readonly string[];
  /** The tool facts the body names, in catalog order. */
  readonly facts: readonly PolicyFact[];
  /** Markdown with `{{company}}` and `{{<fact>}}` placeholders. */
  readonly body: string;
}

/** Every placeholder a template may use. */
export const TEMPLATE_PLACEHOLDERS: readonly string[] = ["company", ...POLICY_FACTS];

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n+/;

/** An evidence request list item code, such as `E-GOV-01.16` or `E-HRS-22`. */
const ERL_CODE = /^E-[A-Z]{3}-\d{2}(?:\.\d+)?$/;

/** A template file as a template; throws on a file that breaks the format. */
export function parseTemplate(file: string): PolicyTemplate {
  const match = FRONT_MATTER.exec(file);

  if (!match) throw new Error("A policy template starts with its front matter.");

  const fields = new Map(
    (match[1] ?? "").split("\n").flatMap((line) => {
      const colon = line.indexOf(":");

      return colon < 0 ? [] : [[line.slice(0, colon).trim(), line.slice(colon + 1).trim()]];
    }),
  );

  const field = (name: string) => {
    const value = fields.get(name);

    if (!value) throw new Error(`A policy template has a ${name}.`);

    return value;
  };

  const list = (name: string) =>
    (fields.get(name) ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");

  const listed = list("facts");
  const evidence = list("evidence");

  if (evidence.length === 0) throw new Error("A policy template names the evidence it serves.");

  const badCodes = evidence.filter((code) => !ERL_CODE.test(code));

  if (badCodes.length > 0) throw new Error(`Unknown evidence codes: ${badCodes.join(", ")}.`);

  const facts = POLICY_FACTS.filter((fact) => listed.includes(fact));
  const unknown = listed.filter((fact) => !isOneOf(POLICY_FACTS, fact));

  if (unknown.length > 0) throw new Error(`Unknown policy facts: ${unknown.join(", ")}.`);

  return {
    key: field("key"),
    name: field("name"),
    description: field("description"),
    evidence,
    facts,
    body: file.slice(match[0].length).trimEnd(),
  };
}

/** The placeholders a body uses, each once, in order. */
export function templatePlaceholders(body: string) {
  return [...new Set([...body.matchAll(/\{\{([a-z_]+)\}\}/g)].map((found) => found[1] ?? ""))];
}

/** A body with the given placeholders filled in; the others stay. */
export function fillTemplate(body: string, values: Readonly<Record<string, string>>) {
  return body.replaceAll(/\{\{([a-z_]+)\}\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? (values[name] ?? placeholder) : placeholder,
  );
}

export const POLICY_TEMPLATES: readonly PolicyTemplate[] = [
  informationSecurity,
  accessControl,
  acceptableUse,
  dataClassification,
  encryption,
  assetManagement,
  hrSecurity,
  riskManagement,
  vendorManagement,
  changeManagement,
  secureDevelopment,
  loggingMonitoring,
  incidentResponse,
  businessContinuity,
  backup,
].map(parseTemplate);

/** The template with this key, or null. */
export function policyTemplate(key: string) {
  return POLICY_TEMPLATES.find((template) => template.key === key) ?? null;
}
