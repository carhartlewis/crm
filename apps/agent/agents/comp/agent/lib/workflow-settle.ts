import type { CompCaller } from "./comp-caller.ts";

/** What the API needs when a turn of an agent step's session ends (spec 5.1, settle). */
export interface Settlement {
  readonly runId: string;
  readonly nodeKey: string;
  /** The `each` item, or null for a plain agent step. */
  readonly itemIndex: number | null;
  /** The session whose result the API reads. */
  readonly sessionId: string;
  /** `completed`, `failed`, `cancelled`, or `paused` when the turn waits for a person. */
  readonly outcome: string;
}

/**
 * Only a workflow's agent step settles anything; a chat, even in a record's Agent tab, never
 * does. The step comes from the caller the engine started the session with, never from the model.
 */
export function settlement(
  caller: CompCaller | null,
  sessionId: string,
  outcome: string,
): Settlement | null {
  if (caller?.origin !== "workflow" || !caller.workspaceId || !caller.workflowStep) return null;

  return { ...caller.workflowStep, sessionId, outcome };
}
