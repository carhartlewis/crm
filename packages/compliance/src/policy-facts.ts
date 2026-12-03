import { POLICY_FACTS, PolicyFact, PolicyFacts, ToolKey } from "@comp/core/compliance";
import { Result, Schema } from "effect";

/**
 * Policy facts (spec 9.4): the tools a policy's text names, such as its identity provider. A fact
 * is a policy value, not a vendor type. A policy stores the facts its text uses (`policy.facts`);
 * drift detection compares them with the tools the workspace is seen to use (phase 3).
 */

export { POLICY_FACTS, PolicyFact, PolicyFacts, ToolKey };

/** The fact and tool key a catalog integration stands for. */
export interface ToolOfIntegration {
  readonly fact: PolicyFact;
  readonly tool: string;
}

/**
 * The fact and tool key of each catalog integration that names a policy tool (9.4): an active
 * vendor with `vendor.integration`, or an active connection, shows the workspace uses it.
 */
export const TOOL_OF_INTEGRATION: ReadonlyMap<string, ToolOfIntegration> = new Map([
  ["okta", { fact: "identity_provider", tool: "okta" }],
  ["google-workspace", { fact: "identity_provider", tool: "google-workspace" }],
  ["microsoft-entra", { fact: "identity_provider", tool: "microsoft-entra" }],
  ["jumpcloud", { fact: "identity_provider", tool: "jumpcloud" }],
  ["jamf", { fact: "device_management", tool: "jamf" }],
  ["kandji", { fact: "device_management", tool: "kandji" }],
  ["intune", { fact: "device_management", tool: "intune" }],
  ["aws", { fact: "cloud_provider", tool: "aws" }],
  ["gcp", { fact: "cloud_provider", tool: "gcp" }],
  ["azure", { fact: "cloud_provider", tool: "azure" }],
  ["vercel", { fact: "cloud_provider", tool: "vercel" }],
  ["github", { fact: "code_host", tool: "github" }],
  ["gitlab", { fact: "code_host", tool: "gitlab" }],
  ["bitbucket", { fact: "code_host", tool: "bitbucket" }],
  ["linear", { fact: "ticketing", tool: "linear" }],
  ["jira", { fact: "ticketing", tool: "jira" }],
] satisfies [string, ToolOfIntegration][]);

/** A policy's stored facts, or the problem with them. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the parse boundary for stored and agent-written facts.
export function decodePolicyFacts(input: unknown) {
  const decoded = Schema.decodeUnknownResult(PolicyFacts)(input, { onExcessProperty: "error" });

  return Result.isSuccess(decoded)
    ? { ok: true as const, facts: decoded.success }
    : { ok: false as const, problem: String(decoded.failure) };
}

/**
 * The hash of the tools a workspace is seen to use for one fact, in the drift dedupe key
 * (`drift:<policyId>:<fact>:<observedHash>`, spec 8.6): the same set in any order gives the same
 * hash. FNV-1a over the sorted, distinct tool keys, as 8 hex digits.
 */
export function observedHash(tools: readonly string[]) {
  const text = [...new Set(tools)].toSorted().join(",");
  let hash = 0x81_1c_9d_c5;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }

  return (hash >>> 0).toString(16).padStart(8, "0");
}
