import { WORKFLOW_COPY } from "./copy";

// Ported from comp-neo (packages/ui/src/patterns/workflow-editor/step-error.ts).
// A failed write whose outcome is not known: the run marks its error text
// with `[<code>] `, and the run view shows the plain sentence instead of the
// marked raw text. One reader for the marker, shared by the canvas card, the
// logs, the waterfall and the detail panel.

/** The marker code an error text starts with, such as `outcome_unknown`. Undefined for a plain error. */
export function stepErrorCode(error: string): string | undefined {
  return /^\[([a-z_]+)\] /.exec(error)?.[1];
}

/** What an error shows: the plain sentence for a known marker, the raw text for anything else. */
export function stepErrorText(
  error: string,
  outcomeUnknown: string = WORKFLOW_COPY.outcomeUnknown,
): string {
  return stepErrorCode(error) === "outcome_unknown" ? outcomeUnknown : error;
}

/** The first line of an error, for the one-line error under a card. */
export function firstErrorLine(error: string): string {
  return stepErrorText(error).split("\n", 1)[0] ?? "";
}
