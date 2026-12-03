/**
 * Durations as people write them in workflows: a whole number and one unit, such as `45s`,
 * `30m`, `2h` or `3d`. Agent step timeouts and `comp.wait({ for })` use this form.
 */

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export const DURATION_PATTERN = /^([1-9][0-9]{0,5})(s|m|h|d)$/;

/** The duration in milliseconds, or null when the text is not a duration. */
export function parseDuration(text: string): number | null {
  const match = DURATION_PATTERN.exec(text.trim());

  if (!match) return null;

  const unit = match[2];

  if (unit !== "s" && unit !== "m" && unit !== "h" && unit !== "d") return null;

  return Number(match[1]) * UNIT_MS[unit];
}
