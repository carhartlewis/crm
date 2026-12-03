import type { TriggerSpec } from "@comp/workflows/definition";
import { EVENT_LABELS } from "@comp/workflows/events";
import type { ScheduleCadence } from "@comp/workflows/schedule";
import type { ApprovalStatus } from "eve/tools/approval";
import type { ToolInfo, WorkflowApi, WorkflowView } from "./workflow-api.ts";

/**
 * Approvals for the tools that change what runs: publish, pause and resume (spec 6). Each asks the
 * member first. eve builds the prompt from the call's input only, so the policy reads the
 * workflow, keeps the prompt text by call ID, and the prompt picks it up. A member who may not
 * change the workflow (a system workflow, for anyone but an owner or admin) is refused before a
 * dialog opens.
 */

/** Prompts waiting for eve to show them, by tool call ID. Bounded, oldest out first. */
const prompts = new Map<string, string>();

const MAX_PROMPTS = 500;

export function rememberPrompt(callId: string, text: string) {
  prompts.delete(callId);
  prompts.set(callId, text);

  while (prompts.size > MAX_PROMPTS) {
    const oldest = prompts.keys().next().value;

    if (oldest === undefined) break;

    prompts.delete(oldest);
  }
}

/** The prompt the policy kept for this call, or `fallback` when there is none. */
export function promptFor(callId: string, fallback: string) {
  return prompts.get(callId) ?? fallback;
}

/** Member-typed text on one short line, so a name cannot add lines to a dialog. */
const inline = (text: string, max = 120) => {
  const flat = text.replace(/\s+/g, " ").trim();

  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

const CADENCE = {
  hour: "Every hour",
  day: "Every day",
  week: "Every week",
} as const satisfies Record<ScheduleCadence, string>;

export function triggerLine(trigger: TriggerSpec) {
  const off = trigger.enabled ? "" : " (off)";

  if (trigger.type === "event") return `${EVENT_LABELS[trigger.event]}${off}`;

  const { schedule } = trigger;
  const when = "every" in schedule ? CADENCE[schedule.every] : `On the cron ${schedule.cron}`;

  return `${when}, ${schedule.timezone}${off}`;
}

const REFUSED = (view: WorkflowView) =>
  ({
    type: "denied",
    reason: view.system
      ? "Only an owner or admin of the workspace can change this system workflow. Tell the member that."
      : "The member may not change this workflow. Tell them that.",
  }) as const;

/**
 * The publish dialog's text: what will go live. It lists how the workflow starts, each step's
 * tool grants with the writes marked, and the agent steps, so the member approves exactly that.
 */
export function publishSummary(
  view: WorkflowView,
  tools: readonly ToolInfo[] | null,
  note: string,
) {
  const { definition } = view;
  const lines = [`Publish “${inline(view.name)}”?`];

  if (note.trim()) lines.push(`What changed: ${inline(note, 280)}`);

  const starts = definition.triggers.map(triggerLine);

  if (definition.manual)
    starts.push(
      definition.manual.input.length > 0
        ? `By hand, with ${definition.manual.input.map((field) => field.name).join(", ")}`
        : "By hand",
    );

  lines.push(`Starts: ${starts.length > 0 ? starts.join("; ") : "nothing (publishing will fail)"}`);

  const readOnly = new Map(
    (tools ?? []).filter((tool) => tool.kind === "comp").map((tool) => [tool.name, tool.readOnly]),
  );

  const grantLines: string[] = [];
  let writes = 0;

  for (const node of definition.nodes) {
    if (node.tools.length === 0) continue;

    const grants = node.tools.map((grant) => {
      if (grant.kind === "app") {
        const app = tools?.find((tool) => tool.connectionId === grant.connectionId)?.app;
        const name = inline(app ?? grant.connectionId, 60);

        if (grant.access === "write") writes += 1;

        return grant.access === "write" ? `${name} (WRITES)` : `${name} (reads)`;
      }

      const known = readOnly.get(grant.tool);

      if (known === false) writes += 1;

      return known === undefined
        ? `${grant.tool} (read or write unknown)`
        : known
          ? `${grant.tool} (reads)`
          : `${grant.tool} (WRITES)`;
    });

    grantLines.push(`- ${inline(node.name, 80)}: ${grants.join(", ")}`);
  }

  lines.push(
    grantLines.length > 0
      ? `Tools (${writes} ${writes === 1 ? "write" : "writes"}):\n${grantLines.join("\n")}`
      : "Tools: none",
  );

  const agents = definition.nodes.flatMap((node) =>
    node.agent
      ? [
          `- ${inline(node.name, 80)}: skill ${inline(node.agent.skill, 60)}, ${node.agent.permissionMode === "manual" ? "Manual" : "Auto"} permissions${node.each ? `, for each batch of ${node.each.batch} (at most ${node.each.maxItems} items)` : ""}`,
        ]
      : [],
  );

  lines.push(agents.length > 0 ? `Agent steps:\n${agents.join("\n")}` : "Agent steps: none");

  if (view.problems.length > 0)
    lines.push(`Problems: ${view.problems.length} (publishing will fail until they are fixed)`);

  return lines.join("\n");
}

export interface ApprovalCall {
  readonly callId: string;
  readonly api: WorkflowApi;
}

/** The publish policy: refuse a member who may not edit; else keep the summary and ask. */
export async function publishApproval(
  { callId, api }: ApprovalCall,
  note: string,
): Promise<ApprovalStatus> {
  const [view, tools] = await Promise.all([api.getWorkflow(), api.listTools()]);

  if (!view.ok) return { type: "denied", reason: view.message };

  if (!view.value.canEdit) return REFUSED(view.value);

  rememberPrompt(callId, publishSummary(view.value, tools.ok ? tools.value : null, note));

  return "user-approval";
}

export type StatusChange = "pause" | "resume";

export function statusPrompt(view: WorkflowView, change: StatusChange) {
  const name = inline(view.name);

  return change === "pause"
    ? `Pause “${name}”? It stops running until it is resumed. Its triggers stay set.`
    : `Resume “${name}”? It starts running again: ${view.definition.triggers.map(triggerLine).join("; ") || "by hand only"}.`;
}

/** The pause and resume policy: refuse a member who may not edit; else ask. */
export async function statusApproval(
  { callId, api }: ApprovalCall,
  change: StatusChange,
): Promise<ApprovalStatus> {
  const view = await api.getWorkflow();

  if (!view.ok) return { type: "denied", reason: view.message };

  if (!view.value.canEdit) return REFUSED(view.value);

  rememberPrompt(callId, statusPrompt(view.value, change));

  return "user-approval";
}
