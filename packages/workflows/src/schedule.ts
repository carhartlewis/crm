import { Cron, Result, Schema } from "effect";

/**
 * Schedule triggers (spec 4.5): a five-field cron expression, or a cadence (`every`), each read in
 * an IANA time zone. A schedule runs at most once per 15 minutes. A cadence takes its minute (and
 * hour and weekday) from an FNV-1a hash of the workflow ID, as comp-neo's `schedule.ts` does, so
 * thousands of daily workflows start across the day and each one keeps its time.
 *
 * Cron matching and time zones come from Effect's `Cron` module, which is DST-aware: a local time
 * that the zone skips (spring change) runs at the next valid time, and a time that the zone
 * repeats (autumn change) runs once.
 */

/** The shortest gap between two runs of one schedule. */
export const SCHEDULE_MIN_INTERVAL_MINUTES = 15;

export const SCHEDULE_CADENCES = ["hour", "day", "week"] as const;

export type ScheduleCadence = (typeof SCHEDULE_CADENCES)[number];

const CronSchedule = Schema.Struct({
  cron: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  timezone: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});

const CadenceSchedule = Schema.Struct({
  every: Schema.Literals(SCHEDULE_CADENCES),
  timezone: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});

/** What a schedule trigger stores. Decoding checks the zone, the fields and the interval. */
export const ScheduleConfig = Schema.Union([CronSchedule, CadenceSchedule]).check(
  Schema.makeFilter((config) => scheduleProblem(config) ?? undefined),
);

export type ScheduleConfig = typeof ScheduleConfig.Type;

/** How many runs the interval check walks from each starting day. */
const SAMPLE_RUNS = 50;

/** Starting days before a spring change, after one and in the autumn. */
const SAMPLE_STARTS = ["2026-01-01T00:00:00Z", "2026-03-20T00:00:00Z", "2026-10-20T00:00:00Z"];

export function isValidTimeZone(timezone: string): boolean {
  try {
    const format = new Intl.DateTimeFormat("en-US", { timeZone: timezone });

    return format.resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

/** FNV-1a over the seed: the same ID always gives the same number. */
export function spreadOf(seed: string): number {
  let hash = 0x811c9dc5;

  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return hash >>> 0;
}

/** The cron of a cadence, at a minute (and hour, and weekday) taken from `seed`. */
export function cadenceCron(every: ScheduleCadence, seed: string): string {
  const spread = spreadOf(seed);
  const minute = spread % 60;
  const hour = Math.floor(spread / 60) % 24;
  const weekday = Math.floor(spread / 1440) % 7;

  switch (every) {
    case "hour":
      return `${minute} * * * *`;
    case "day":
      return `${minute} ${hour} * * *`;
    case "week":
      return `${minute} ${hour} * * ${weekday}`;
  }
}

/** The cron expression a schedule runs on. `seed` is the workflow ID; only a cadence reads it. */
export function cronOf(config: ScheduleConfig, seed: string): string {
  return "every" in config ? cadenceCron(config.every, seed) : config.cron.trim();
}

function parseCron(cron: string, timezone: string): Cron.Cron | null {
  if (cron.trim().split(/\s+/).length !== 5) return null;

  const parsed = Cron.parse(cron.trim(), timezone);

  return Result.isSuccess(parsed) ? parsed.success : null;
}

function nextOf(cron: Cron.Cron, after: Date): Date | null {
  try {
    return Cron.next(cron, after);
  } catch {
    return null;
  }
}

/** Null when the schedule is fine; else a fixed sentence that never repeats the input. */
export function scheduleProblem(config: ScheduleConfig): string | null {
  if (!isValidTimeZone(config.timezone)) return "Use an IANA time zone, such as Europe/London.";

  if ("every" in config) return null;

  if (config.cron.trim().split(/\s+/).length !== 5)
    return "Use five fields: minute, hour, day of month, month, day of week.";

  const cron = parseCron(config.cron, config.timezone);

  if (!cron) return "That is not a valid cron expression.";

  for (const start of SAMPLE_STARTS) {
    let previous = nextOf(cron, new Date(start));

    if (!previous) return "That schedule never runs.";

    for (let index = 1; index < SAMPLE_RUNS; index += 1) {
      const next = nextOf(cron, previous);

      if (!next) break;

      if (next.getTime() - previous.getTime() < SCHEDULE_MIN_INTERVAL_MINUTES * 60_000)
        return `A schedule cannot run more often than every ${SCHEDULE_MIN_INTERVAL_MINUTES} minutes.`;

      previous = next;
    }
  }

  return null;
}

/**
 * The first run strictly after `after`, or null when the schedule has none (or no longer parses).
 * `seed` is the workflow ID, which places a cadence.
 */
export function nextRunAt(config: ScheduleConfig, after: Date, seed: string): Date | null {
  const cron = parseCron(cronOf(config, seed), config.timezone);

  return cron ? nextOf(cron, after) : null;
}
