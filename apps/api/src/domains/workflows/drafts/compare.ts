import type { WorkflowDefinition, WorkflowNode } from "@comp/workflows/definition";
import { isJsonObject, type JsonValue } from "@comp/workflows/json";

/** Compare and the draft's fingerprint (spec 5.4, ADR 0042): definitions as canonical JSON. */

/** Line endings as LF, so code compares whatever editor wrote it. */
export const toLf = (text: string) => text.replaceAll("\r\n", "\n");

/** JSON with sorted keys, so two definitions compare equal whatever order a store keeps. */
function canonical(value: JsonValue | undefined): string {
  if (value === undefined) return "null";

  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;

  if (isJsonObject(value))
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;

  return JSON.stringify(value) ?? "null";
}

/** What the compare reads as JSON: a definition, or one part of it. */
type Comparable =
  | WorkflowDefinition
  | Omit<WorkflowNode, "code">
  | readonly string[]
  | WorkflowDefinition["triggers"]
  | WorkflowDefinition["manual"];

const jsonOf = (value: Comparable): JsonValue => {
  const json: JsonValue = JSON.parse(JSON.stringify(value));

  return json;
};

const differs = (a: Comparable, b: Comparable) => canonical(jsonOf(a)) !== canonical(jsonOf(b));

const sortedEdges = (definition: WorkflowDefinition) =>
  definition.edges.map((edge) => `${edge.from}>${edge.to}`).toSorted();

/**
 * A fingerprint of the stored draft. The publish dialog and the agent's publish approval send the
 * one they showed, and publish refuses a draft that changed since (another member's edit must
 * never go live as the approver's).
 */
export function draftVersionOf(draft: JsonValue | null): string {
  return new Bun.CryptoHasher("sha256")
    .update(canonical(draft ?? null))
    .digest("hex")
    .slice(0, 32);
}

/** True when two definitions are the same graph, code, triggers and manual input. */
export function sameDefinition(a: WorkflowDefinition, b: WorkflowDefinition): boolean {
  return canonical(jsonOf(a)) === canonical(jsonOf(b));
}

/**
 * A line diff of two texts, longest common subsequence first: `+ ` for an added line, `- ` for a
 * removed one, and two spaces for a line both have. Empty when they are the same.
 */
export function lineDiff(before: string, after: string): string {
  if (before === after) return "";

  const a = before === "" ? [] : toLf(before).split("\n");
  const b = after === "" ? [] : toLf(after).split("\n");
  const rows = a.length + 1;
  const cols = b.length + 1;
  const lcs = new Uint32Array(rows * cols);

  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      lcs[i * cols + j] =
        a[i] === b[j]
          ? (lcs[(i + 1) * cols + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * cols + j] ?? 0, lcs[i * cols + j + 1] ?? 0);

  const lines: string[] = [];
  let i = 0;
  let j = 0;

  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push(`  ${a[i]}`);
      i += 1;
      j += 1;
    } else if ((lcs[(i + 1) * cols + j] ?? 0) >= (lcs[i * cols + j + 1] ?? 0)) {
      lines.push(`- ${a[i]}`);
      i += 1;
    } else {
      lines.push(`+ ${b[j]}`);
      j += 1;
    }
  }

  for (; i < a.length; i += 1) lines.push(`- ${a[i]}`);

  for (; j < b.length; j += 1) lines.push(`+ ${b[j]}`);

  return lines.join("\n");
}

export interface StepComparison {
  readonly key: string;
  readonly name: string;
  readonly status: "added" | "removed" | "changed" | "same";
  readonly settingsChanged: boolean;
  readonly codeDiff: string;
}

export interface Comparison {
  readonly steps: readonly StepComparison[];
  readonly edgesChanged: boolean;
  readonly triggersChanged: boolean;
  readonly manualChanged: boolean;
  readonly same: boolean;
}

const settingsOf = ({ code: _code, ...settings }: WorkflowNode) => settings;

/**
 * A workflow against its preset (Compare, spec 8.7): each step added, removed, changed or the
 * same, with a line diff of its code, and whether the edges, triggers or manual input changed.
 * "Added" means the workflow has a step that the preset does not.
 */
export function compareDefinitions(
  workflow: WorkflowDefinition,
  preset: WorkflowDefinition,
): Comparison {
  const presetSteps = new Map(preset.nodes.map((node) => [node.key, node]));
  const workflowKeys = new Set(workflow.nodes.map((node) => node.key));
  const steps: StepComparison[] = [];

  for (const node of workflow.nodes) {
    const old = presetSteps.get(node.key);
    const codeDiff = lineDiff(old?.code ?? "", node.code ?? "");

    if (!old) {
      steps.push({
        key: node.key,
        name: node.name,
        status: "added",
        settingsChanged: true,
        codeDiff,
      });
      continue;
    }

    const settingsChanged =
      canonical(jsonOf(settingsOf(old))) !== canonical(jsonOf(settingsOf(node)));

    steps.push({
      key: node.key,
      name: node.name,
      status: settingsChanged || codeDiff !== "" ? "changed" : "same",
      settingsChanged,
      codeDiff,
    });
  }

  for (const node of preset.nodes)
    if (!workflowKeys.has(node.key))
      steps.push({
        key: node.key,
        name: node.name,
        status: "removed",
        settingsChanged: true,
        codeDiff: lineDiff(node.code ?? "", ""),
      });

  const edgesChanged = differs(sortedEdges(workflow), sortedEdges(preset));
  const triggersChanged = differs(workflow.triggers, preset.triggers);
  const manualChanged = differs(workflow.manual, preset.manual);

  return {
    steps,
    edgesChanged,
    triggersChanged,
    manualChanged,
    same:
      !edgesChanged &&
      !triggersChanged &&
      !manualChanged &&
      steps.every((step) => step.status === "same"),
  };
}
