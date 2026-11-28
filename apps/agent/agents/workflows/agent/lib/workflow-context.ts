import { triggerLine } from "./approvals.ts";
import type { WorkflowView } from "./workflow-api.ts";

/** Member-typed text on one short line, so a name cannot add lines to the instructions. */
const inline = (text: string, max = 120) => text.replace(/\s+/g, " ").trim().slice(0, max);

/**
 * What the agent knows about its workflow at the start of a turn: the name, who may change it,
 * whether it is live, and a short outline. It is context, not the current state: the tools read
 * the draft again before any change.
 */
export function workflowContextInstructions(view: WorkflowView) {
  const lines = [
    "## This chat's workflow",
    "",
    `- Name: ${inline(view.name) || "(no name yet)"}`,
    `- Status: ${view.status}${view.activeRevision === null ? ", never published" : `, version ${view.activeRevision} is live`}${view.draftDiffers ? "; the draft has changes that are not published" : ""}`,
    `- Steps: ${view.definition.nodes.length === 0 ? "none yet" : view.definition.nodes.map((node) => `${node.key} (${node.agent ? "agent" : node.hasCode ? "code" : "no code yet"})`).join(", ")}`,
    `- Starts: ${view.definition.triggers.map(triggerLine).join("; ") || "no trigger yet"}`,
  ];

  if (view.problems.length > 0)
    lines.push(`- Problems that block publishing: ${view.problems.length}`);

  if (view.system) {
    lines.push(
      "",
      view.canEdit
        ? `This is a system workflow (${view.presetKey ?? "preset"}). The member is an owner or admin, so they may change it. Once changed, it no longer takes preset updates until someone uses Reset to default.`
        : `This is a system workflow (${view.presetKey ?? "preset"}). The member is not an owner or admin, so they may read it, see its runs and run it by hand, but not change it. Do not try to change it: say that an owner or admin must make the change.`,
    );
  } else if (!view.canEdit) {
    lines.push("", "The member may not change this workflow. Read and explain only.");
  }

  return lines.join("\n");
}
