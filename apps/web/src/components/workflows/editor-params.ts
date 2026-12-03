import type { StepDetailTab } from "@comp/ui/patterns/workflow/step-detail";
import { WORKFLOW_LOG_VIEWS } from "@comp/ui/patterns/workflow/workflow-logs";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";

/** The editor's two panes in tabs below 64rem (spec 8.2, ADR 0039). */
export const EDITOR_PANES = ["chat", "workflow"] as const;

export type EditorPane = (typeof EDITOR_PANES)[number];

/** The detail panel's tabs. Kept here so the panel's chunk stays out of the editor's. */
const STEP_TABS = ["details", "last-run", "code"] as const satisfies readonly StepDetailTab[];

/** `?versions=1`, `?compare=1`. */
const flag = parseAsStringLiteral(["1"] as const);

/**
 * The editor's view state in the URL (spec 8.3 to 8.7), so every view is linkable and back-safe:
 * the selected step and its tab, the logs view, the shown run, the open sheets and the pane.
 * Defaults stay out of the URL.
 */
export const editorParams = {
  step: parseAsString,
  stepTab: parseAsStringLiteral(STEP_TABS).withDefault("details"),
  logs: parseAsStringLiteral(WORKFLOW_LOG_VIEWS).withDefault("timeline"),
  run: parseAsString,
  versions: flag,
  compare: flag,
  pane: parseAsStringLiteral(EDITOR_PANES).withDefault("chat"),
};

export function useEditorParams() {
  return useQueryStates(editorParams, { clearOnDefault: true });
}
