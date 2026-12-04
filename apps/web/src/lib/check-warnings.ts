import { CHECKS, checkIdOf } from "@comp/workflows/checks";

/**
 * A system check's warning before it pauses (spec 10.3, `CHECKS[id].pauseWarning`): what stops for
 * the workspace until it resumes. Null for a workflow that is not a check.
 */
export function checkPauseWarning(presetKey: string | null): string | null {
  const id = checkIdOf(presetKey);

  return id === null ? null : CHECKS[id].pauseWarning;
}
