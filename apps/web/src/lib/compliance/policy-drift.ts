import { isOneOf, POLICY_FACTS, type PolicyFact, type PolicyFacts } from "@comp/core/compliance";
import { TOOL_OF_INTEGRATION } from "@comp/compliance/policy-facts";
import { integrationById } from "@comp/integrations";
import type { Policy, PolicyVersion, Task, Vendor } from "./rows.ts";

/**
 * How a policy's drift reads on its sheet (spec 9.4). The hub decides drift: `policy-drift`
 * opens one task per policy and fact (`policy_drift:<policyId>:<fact>`) and closes it when the
 * tools match again, or when the drift draft is published or declined. The sheet shows those
 * open tasks with the tools the synced vendors and connections show in use. Pure, so tested.
 */

/** The words for each fact, as the sheet names it. */
export const POLICY_FACT_LABELS = {
  identity_provider: "Identity provider",
  device_management: "Device management",
  cloud_provider: "Cloud provider",
  code_host: "Code host",
  ticketing: "Ticketing",
} as const satisfies Record<PolicyFact, string>;

/** Tool keys the catalog has no entry for, named as their makers write them. */
const TOOL_NAMES = new Map([
  ["google-workspace", "Google Workspace"],
  ["microsoft-entra", "Microsoft Entra ID"],
  ["jumpcloud", "JumpCloud"],
  ["gcp", "Google Cloud"],
  ["aws", "AWS"],
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["none", "None"],
]);

/** A tool key as people read it: "okta" is Okta, "google-workspace" is Google Workspace. */
export function toolName(key: string) {
  const known = TOOL_NAMES.get(key) ?? integrationById(key)?.name;

  if (known) return known;

  return key
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** The `subject_ref` prefix of a policy's drift tasks. */
const DRIFT_PREFIX = "policy_drift";

/** The fact a drift task is about, when the task is one of `policyId`'s drift tasks. */
export function driftFactOf(subjectRef: string | null, policyId: string): PolicyFact | null {
  const [prefix, id, fact, ...rest] = (subjectRef ?? "").split(":");

  if (prefix !== DRIFT_PREFIX || id !== policyId || rest.length > 0) return null;

  return fact !== undefined && isOneOf(POLICY_FACTS, fact) ? fact : null;
}

/** The facts of a policy that drift now: those with an open drift task, in `POLICY_FACTS` order. */
export function driftedFacts(
  tasks: readonly (Pick<Task, "subject_ref" | "status"> & {
    readonly archived_at?: string | null;
  })[],
  policyId: string,
): readonly PolicyFact[] {
  const open = new Set(
    tasks.flatMap((task) => {
      if (task.archived_at || task.status === "done" || task.status === "canceled") return [];

      const fact = driftFactOf(task.subject_ref, policyId);

      return fact ? [fact] : [];
    }),
  );

  return POLICY_FACTS.filter((fact) => open.has(fact));
}

/** The part of a connection the sheet reads: its catalog id and whose it is. */
export interface ToolConnection {
  readonly integration: string;
  readonly user_id: string | null;
}

/**
 * The tools the workspace is seen to use for each fact, from what syncs to the browser: active
 * vendors by `vendor.integration`, and workspace connections. The hub also counts members'
 * sign-in provider, which the browser can't see.
 */
export function observedTools(
  vendors: readonly Pick<Vendor, "integration" | "status">[],
  connections: readonly ToolConnection[],
): ReadonlyMap<PolicyFact, readonly string[]> {
  const seen = new Map<PolicyFact, Set<string>>();

  const add = (integration: string | null) => {
    const tool = integration ? TOOL_OF_INTEGRATION.get(integration) : undefined;

    if (!tool) return;

    const tools = seen.get(tool.fact) ?? new Set<string>();

    tools.add(tool.tool);
    seen.set(tool.fact, tools);
  };

  for (const vendor of vendors) if (vendor.status !== "archived") add(vendor.integration);

  for (const connection of connections)
    if (connection.user_id === null) add(connection.integration);

  return new Map([...seen].map(([fact, tools]) => [fact, [...tools].toSorted()]));
}

/** One drifted fact, as the sheet says it. */
export interface DriftLine {
  readonly fact: PolicyFact;
  readonly label: string;
  /** The tool the policy names, such as Okta; null when it names none. */
  readonly stated: string | null;
  /** The tools seen in use for the fact, by name. */
  readonly observed: readonly string[];
}

/** Each drifted fact with the tool the policy names and the tools seen in use. */
export function driftLines(
  facts: PolicyFacts,
  drifted: readonly PolicyFact[],
  observed: ReadonlyMap<PolicyFact, readonly string[]>,
): readonly DriftLine[] {
  return drifted.map((fact) => {
    const stated = facts[fact];

    return {
      fact,
      label: POLICY_FACT_LABELS[fact],
      stated: stated ? toolName(stated) : null,
      observed: (observed.get(fact) ?? []).map(toolName),
    };
  });
}

/**
 * The line over a drift draft (spec 4.6): "Drafted for drift: Okta → Google Workspace", from
 * the tool the policy names to the one the draft names. Null for any other version.
 */
export function driftDraftLine(
  policy: Pick<Policy, "facts">,
  version: Pick<PolicyVersion, "source" | "drift_fact" | "facts">,
) {
  if (version.source !== "drift" || !version.drift_fact) return null;

  if (!isOneOf(POLICY_FACTS, version.drift_fact)) return "Drafted for drift";

  const from = policy.facts[version.drift_fact];
  const to = version.facts[version.drift_fact];

  if (from && to && from !== to) return `Drafted for drift: ${toolName(from)} → ${toolName(to)}`;

  return `Drafted for drift: ${POLICY_FACT_LABELS[version.drift_fact].toLowerCase()}`;
}
