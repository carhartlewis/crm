import {
  POLICY_FACTS,
  PolicyFact,
  PolicyFacts,
  type PolicyStatus,
  ToolKey,
} from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { Result, Schema } from "effect";
import { addDays } from "./state.ts";
import type { TaskDraft } from "./tasks.ts";

/**
 * Policy facts (spec 9.4): the tools a policy's text names, such as its identity provider. A fact
 * is a policy value, not a vendor type. A policy stores the facts its text uses (`policy.facts`);
 * drift detection compares them with the tools the workspace is seen to use: the `policy-drift`
 * listener reads the rows, and the rules here decide.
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

// ─── Observed tools (spec 9.4) ───────────────────────────────────────────────────────────────

/**
 * The fact and tool key of a member's sign-in provider (better-auth `account.provider_id`), for
 * members whose address is on the workspace website's domain.
 */
export const TOOL_OF_PROVIDER: ReadonlyMap<string, ToolOfIntegration> = new Map([
  ["google", { fact: "identity_provider", tool: "google-workspace" }],
  ["microsoft", { fact: "identity_provider", tool: "microsoft-entra" }],
  ["okta", { fact: "identity_provider", tool: "okta" }],
] satisfies [string, ToolOfIntegration][]);

/** How a member reads a tool key; a key with no name reads as itself. */
const TOOL_NAMES: ReadonlyMap<string, string> = new Map([
  ["okta", "Okta"],
  ["google-workspace", "Google Workspace"],
  ["microsoft-entra", "Microsoft Entra ID"],
  ["jumpcloud", "JumpCloud"],
  ["jamf", "Jamf"],
  ["kandji", "Kandji"],
  ["intune", "Microsoft Intune"],
  ["aws", "AWS"],
  ["gcp", "Google Cloud"],
  ["azure", "Microsoft Azure"],
  ["vercel", "Vercel"],
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["bitbucket", "Bitbucket"],
  ["linear", "Linear"],
  ["jira", "Jira"],
  ["none", "no tool"],
]);

export function toolName(tool: string) {
  return TOOL_NAMES.get(tool) ?? tool;
}

/** Each fact as a member reads it. */
export const FACT_LABELS: Readonly<Record<PolicyFact, string>> = {
  identity_provider: "identity provider",
  device_management: "device management",
  cloud_provider: "cloud provider",
  code_host: "code host",
  ticketing: "ticketing tool",
};

/** The tools a workspace is seen to use for each fact: distinct tool keys, sorted. */
export type ObservedTools = Readonly<Record<PolicyFact, readonly string[]>>;

/** What `observedTools` reads, as ids. */
export interface ObservedSources {
  /** The integrations of active vendors and of their workspace connections. */
  readonly integrations: readonly string[];
  /** The sign-in providers of members on the workspace website's domain. */
  readonly signInProviders: readonly string[];
}

/** The tools of each fact from integration and provider ids; an id with no tool is skipped. */
export function observedToolsOf(sources: ObservedSources): ObservedTools {
  const seen = new Map<PolicyFact, Set<string>>(POLICY_FACTS.map((fact) => [fact, new Set()]));

  const add = (entry: ToolOfIntegration | undefined) => {
    if (entry) seen.get(entry.fact)?.add(entry.tool);
  };

  for (const id of sources.integrations) add(TOOL_OF_INTEGRATION.get(id));

  for (const id of sources.signInProviders) add(TOOL_OF_PROVIDER.get(id));

  const tools = (fact: PolicyFact) => [...(seen.get(fact) ?? [])].toSorted();

  return {
    identity_provider: tools("identity_provider"),
    device_management: tools("device_management"),
    cloud_provider: tools("cloud_provider"),
    code_host: tools("code_host"),
    ticketing: tools("ticketing"),
  };
}

/** The host of a workspace website without `www.`, or null when it is not a URL. */
export function websiteDomain(website: string) {
  const text = website.trim();
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;

  if (!URL.canParse(candidate)) return null;

  const host = new URL(candidate).hostname.toLowerCase().replace(/^www\./, "");

  return host.includes(".") ? host : null;
}

/** Whether an address is on the domain or one of its subdomains. */
export function onDomain(email: string, domain: string) {
  const at = email.lastIndexOf("@");

  if (at < 0) return false;

  const host = email
    .slice(at + 1)
    .trim()
    .toLowerCase();

  return host === domain || host.endsWith(`.${domain}`);
}

// ─── Drift (spec 9.4) ────────────────────────────────────────────────────────────────────────

/**
 * Whether a policy's value for a fact drifts from the tools in use: the observed set does not
 * hold the value. `none` drifts once any tool is seen. With no tool seen for the fact, nothing
 * is known, so nothing drifts: archiving the only identity provider vendor is not yet a change
 * of identity provider.
 */
export function isDrift(value: string, observed: readonly string[]) {
  if (observed.length === 0) return false;

  return value === "none" || !observed.includes(value);
}

/** One fact of one published policy, checked against the tools in use. */
export interface FactCheck {
  readonly policyId: string;
  readonly fact: PolicyFact;
  readonly value: string;
  readonly observed: readonly string[];
  /** `observedHash(observed)`, in the drift dedupe keys and the draft's operation id. */
  readonly hash: string;
  readonly drift: boolean;
}

/** Every fact each policy's text uses, checked against the tools in use. */
export function driftChecks(
  policies: readonly { readonly id: string; readonly facts: PolicyFacts }[],
  observed: ObservedTools,
): readonly FactCheck[] {
  return policies.flatMap((policy) =>
    POLICY_FACTS.flatMap((fact) => {
      const value = policy.facts[fact];

      if (value === undefined) return [];

      const tools = observed[fact];

      return [
        {
          policyId: policy.id,
          fact,
          value,
          observed: tools,
          hash: observedHash(tools),
          drift: isDrift(value, tools),
        },
      ];
    }),
  );
}

export interface DriftEvent {
  readonly type: "policy.drift_detected" | "policy.drift_resolved";
  readonly policyId: string;
  readonly fact: PolicyFact;
  readonly dedupeKey: string;
}

/**
 * The drift events of the checks (spec 9.4). A drift is detected once per observed set (the
 * dedupe key holds its hash), so a change to other tools that still drifts is a new drift. A
 * fact that matches again resolves only a drift that is open.
 */
export function planDriftEvents(
  checks: readonly FactCheck[],
  open: (policyId: string, fact: PolicyFact) => boolean,
): readonly DriftEvent[] {
  return checks.flatMap((check): DriftEvent[] => {
    if (check.drift) {
      return [
        {
          type: "policy.drift_detected",
          policyId: check.policyId,
          fact: check.fact,
          dedupeKey: DEDUPE_KEYS.drift(check.policyId, check.fact, check.hash),
        },
      ];
    }

    if (!open(check.policyId, check.fact)) return [];

    return [
      {
        type: "policy.drift_resolved",
        policyId: check.policyId,
        fact: check.fact,
        dedupeKey: DEDUPE_KEYS.driftResolved(check.policyId, check.fact, check.hash),
      },
    ];
  });
}

// ─── The Policy drift task rule (spec 8.4.1) ─────────────────────────────────────────────────

/** A drift task is due this many days after the drift is detected. */
export const POLICY_DRIFT_DUE_DAYS = 30;

export const policyDriftRef = (policyId: string, fact: PolicyFact) =>
  `policy_drift:${policyId}:${fact}`;

/** The Policy drift rule's task operations; the same shape as `TaskOp` for `policy_drift`. */
export type DriftTaskOp =
  | {
      readonly op: "ensure";
      readonly task: Omit<TaskDraft, "rule"> & { readonly rule: "policy_drift" };
    }
  | { readonly op: "close"; readonly rule: "policy_drift"; readonly subjectRef: string };

export interface PolicyDriftTaskFacts {
  /**
   * `detected`: `policy.drift_detected`; `resolved`: `policy.drift_resolved`; `decided`: the drift
   * draft of this fact was published or declined.
   */
  readonly trigger: "detected" | "resolved" | "decided";
  readonly fact: PolicyFact;
  /** Null when the policy is gone. */
  readonly policy: {
    readonly id: string;
    readonly name: string;
    readonly status: PolicyStatus;
    readonly ownerUserId: string | null;
  } | null;
  /** Whether the fact drifts now: a detection the tools have since undone opens nothing. */
  readonly drifting: boolean;
  /** When the drift was detected; the due date counts from it, so a rerun keeps it. */
  readonly detectedAt: Date;
  readonly workspaceOwnerUserId: string | null;
}

/** The Policy drift rule: one task per policy and fact, for the policy owner (8.4.1). */
export function planPolicyDrift(facts: PolicyDriftTaskFacts): readonly DriftTaskOp[] {
  const { policy, fact } = facts;

  if (!policy) return [];

  const subjectRef = policyDriftRef(policy.id, fact);
  const close: DriftTaskOp = { op: "close", rule: "policy_drift", subjectRef };

  if (facts.trigger !== "detected" || policy.status === "archived" || !facts.drifting) {
    return [close];
  }

  return [
    {
      op: "ensure",
      task: {
        rule: "policy_drift",
        subjectRef,
        title: `Update ${policy.name}: its ${FACT_LABELS[fact]} changed`,
        closesWhen:
          "Closes when the policy matches the tools in use again, or when its drift draft is published or declined.",
        assigneeUserId: policy.ownerUserId ?? facts.workspaceOwnerUserId,
        dueAt: addDays(facts.detectedAt, POLICY_DRIFT_DUE_DAYS),
        priority: "normal",
        links: { policyId: policy.id },
      },
    },
  ];
}
