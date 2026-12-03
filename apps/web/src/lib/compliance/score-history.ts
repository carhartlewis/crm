import type { FrameworkScoreDay } from "./rows.ts";

/**
 * A framework's score over time (spec 4.9), from the synced `framework_score_day` rows that
 * `score-history` writes once per framework and UTC day. Pure, so tested.
 */

/** How many days the framework sheet shows. */
export const HISTORY_DAYS = 90;

export interface ScorePoint {
  /** `YYYY-MM-DD`, UTC. */
  readonly day: string;
  /** 0 to 100; null on a day with nothing scored (a gap in the line). */
  readonly percent: number | null;
  readonly met: number;
  readonly scored: number;
}

const DAY = 86_400_000;

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/**
 * The framework's days in the window, oldest first. Today's point is the live score when one is
 * given: the stored row for today is written when the day closes, and the sheet should agree
 * with the score above it.
 */
export function scoreSeries(
  rows: readonly FrameworkScoreDay[],
  frameworkId: string,
  now: Date,
  live: Omit<ScorePoint, "day"> | null,
  days = HISTORY_DAYS,
): readonly ScorePoint[] {
  const today = dayOf(now);
  const first = dayOf(new Date(now.getTime() - (days - 1) * DAY));

  const stored = rows
    .flatMap((row) => {
      const day = row.day.slice(0, 10);

      const shown =
        row.framework_id === frameworkId &&
        day >= first &&
        day <= today &&
        !(live && day === today);

      return shown ? [{ day, percent: row.percent, met: row.met, scored: row.scored }] : [];
    })
    .toSorted((left, right) => left.day.localeCompare(right.day));

  return live ? [...stored, { day: today, ...live }] : stored;
}
