import { Result, Schema } from "effect";

/**
 * Policy facts (spec 9.4): the tools a policy's text names, such as its identity provider. A fact
 * is a policy value, not a vendor type. A policy stores the facts its text uses (`policy.facts`);
 * drift detection compares them with the tools the workspace is seen to use (phase 3).
 */

export const POLICY_FACTS = [
  "identity_provider",
  "device_management",
  "cloud_provider",
  "code_host",
  "ticketing",
] as const;

export type PolicyFact = (typeof POLICY_FACTS)[number];

/** A tool key, such as `okta` or `google-workspace`, or `none` when the policy names no tool. */
export const ToolKey = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/));

/** The facts of one policy. A fact its text does not use is absent. */
export const PolicyFacts = Schema.Struct({
  identity_provider: Schema.optional(ToolKey),
  device_management: Schema.optional(ToolKey),
  cloud_provider: Schema.optional(ToolKey),
  code_host: Schema.optional(ToolKey),
  ticketing: Schema.optional(ToolKey),
});

export type PolicyFacts = typeof PolicyFacts.Type;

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
