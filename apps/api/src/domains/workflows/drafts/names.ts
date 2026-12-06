/** The rules for a workflow's name and description (spec 6). */

/** The longest workflow name. */
export const WORKFLOW_NAME_MAX = 120;

/** The longest workflow description. */
export const WORKFLOW_DESCRIPTION_MAX = 1000;

/** The name a new workflow gets until the agent or the member names it. */
export const UNTITLED_WORKFLOW = "Untitled workflow";

/** Null when the name is fine; else the sentence to show. */
export function workflowNameProblem(name: string): string | null {
  const trimmed = name.trim();

  if (trimmed === "") return "Give the workflow a name.";

  return [...trimmed].length > WORKFLOW_NAME_MAX
    ? `Keep the name to ${WORKFLOW_NAME_MAX} characters or fewer.`
    : null;
}

/** Null when the description is fine; else the sentence to show. */
export function workflowDescriptionProblem(description: string): string | null {
  return [...description.trim()].length > WORKFLOW_DESCRIPTION_MAX
    ? `Keep the description to ${WORKFLOW_DESCRIPTION_MAX} characters or fewer.`
    : null;
}
