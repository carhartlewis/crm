// Ported from comp-neo (packages/ui/src/patterns/workflow-editor/schedule-label.ts),
// without cronstrue: the CRM has no cron reader, so an expression with no
// short sentence stays as written. The label never claims more than the
// schedule says.

/**
 * The words of a schedule sentence; the app supplies them in the reader's
 * language. Each takes the time zone last, written after the time.
 */
export type ScheduleCopy = {
  /** Sunday first. */
  days: readonly [string, string, string, string, string, string, string];
  everyMinutes: (minutes: number) => string;
  everyHours: (hours: number) => string;
  daily: (time: string, timezone: string) => string;
  weekdays: (time: string, timezone: string) => string;
  weekly: (day: string, time: string, timezone: string) => string;
  monthly: (day: number, time: string, timezone: string) => string;
  /** A cadence that spreads runs out: the label says how often, never the minute the app picked. */
  cadence?: Record<"hour" | "day" | "week", string>;
  /** The first to fourth weekday of each month, from `D#N`. */
  nthWeekday?: (nth: 1 | 2 | 3 | 4, day: string, time: string, timezone: string) => string;
  /** From `L` as the day of the month. */
  lastDayOfMonth?: (time: string, timezone: string) => string;
  /** From `L` in March, June, September and December. */
  lastDayOfQuarter?: (time: string, timezone: string) => string;
  /** A day of the month in January, April, July and October. */
  quarterDay?: (day: number, time: string, timezone: string) => string;
};

const WHOLE = /^\d{1,2}$/;

function clock(hour: string, minute: string): string | null {
  if (!WHOLE.test(hour) || !WHOLE.test(minute)) return null;

  if (Number(hour) > 23 || Number(minute) > 59) return null;

  return `${Number(hour)}:${minute.padStart(2, "0")}`;
}

function every(field: string): number | null {
  const match = /^\*\/(\d{1,2})$/.exec(field);

  return match?.[1] ? Number(match[1]) : null;
}

function dayOfMonth(day: string): number | null {
  return WHOLE.test(day) && Number(day) >= 1 && Number(day) <= 31 ? Number(day) : null;
}

/** The short sentence for a quarterly shape, or null. */
function quarterSentence(
  day: string,
  month: string,
  at: string,
  timezone: string,
  copy: ScheduleCopy,
): string | null {
  if (day === "L" && month === "3,6,9,12") return copy.lastDayOfQuarter?.(at, timezone) ?? null;

  const quarterDay = month === "1,4,7,10" ? dayOfMonth(day) : null;

  return quarterDay ? (copy.quarterDay?.(quarterDay, at, timezone) ?? null) : null;
}

/** The short sentence for a common shape, or null. */
function shortSentence(cron: string, timezone: string, copy: ScheduleCopy): string | null {
  const fields = cron.split(/\s+/);

  if (fields.length !== 5) return null;

  const [minute = "", hour = "", day = "", month = "", week = ""] = fields;

  const minutes = every(minute);

  if (minutes && hour === "*" && day === "*" && month === "*" && week === "*")
    return copy.everyMinutes(minutes);

  const hours = every(hour);

  if (hours && minute === "0" && day === "*" && month === "*" && week === "*")
    return copy.everyHours(hours);

  const at = clock(hour, minute);

  if (!at) return null;

  if (week === "*" && (month === "1,4,7,10" || month === "3,6,9,12"))
    return quarterSentence(day, month, at, timezone, copy);

  if (month !== "*") return null;

  if (day === "*" && week === "*") return copy.daily(at, timezone);

  if (day === "L" && week === "*") return copy.lastDayOfMonth?.(at, timezone) ?? null;

  const nth = /^([0-6])#([1-4])$/.exec(week);

  const ordinal = ([1, 2, 3, 4] as const).find((value) => value === Number(nth?.[2]));

  if (day === "*" && nth?.[1] && ordinal)
    return copy.nthWeekday?.(ordinal, copy.days[Number(nth[1])] ?? "", at, timezone) ?? null;

  if (day === "*" && week === "1-5") return copy.weekdays(at, timezone);

  if (day === "*" && /^[0-6]$/.test(week))
    return copy.weekly(copy.days[Number(week)] ?? "", at, timezone);

  const monthDay = week === "*" ? dayOfMonth(day) : null;

  return monthDay ? copy.monthly(monthDay, at, timezone) : null;
}

/**
 * A short sentence for a schedule, such as "Every Monday at 9:00 UTC". The
 * common shapes use the copy's words; any other expression stays as written.
 * With `cadence`, the schedule is a cadence: the label is only "Every day",
 * not the minute and hour derived for it.
 */
export function scheduleLabel(
  cron: string,
  timezone: string,
  copy: ScheduleCopy = SCHEDULE_COPY,
  cadence?: "hour" | "day" | "week",
): string {
  const named = cadence ? copy.cadence?.[cadence] : undefined;

  if (named) return named;

  const expression = cron.trim();
  const short = shortSentence(expression, timezone, copy);

  if (short) return short;

  return `${expression} ${timezone}`;
}

/** The English words, Sunday first. */
export const SCHEDULE_COPY: ScheduleCopy = {
  days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  everyMinutes: (minutes) => `Every ${minutes} minutes`,
  everyHours: (hours) => `Every ${hours} hours`,
  daily: (time, timezone) => `Every day at ${time} ${timezone}`,
  weekdays: (time, timezone) => `Weekdays at ${time} ${timezone}`,
  weekly: (day, time, timezone) => `Every ${day} at ${time} ${timezone}`,
  monthly: (day, time, timezone) => `Day ${day} of each month at ${time} ${timezone}`,
  cadence: { hour: "Every hour", day: "Every day", week: "Every week" },
  nthWeekday: (nth, day, time, timezone) =>
    `${["First", "Second", "Third", "Fourth"][nth - 1]} ${day} of each month at ${time} ${timezone}`,
  lastDayOfMonth: (time, timezone) => `Last day of each month at ${time} ${timezone}`,
  lastDayOfQuarter: (time, timezone) => `Last day of each quarter at ${time} ${timezone}`,
  quarterDay: (day, time, timezone) => `Day ${day} of each quarter at ${time} ${timezone}`,
};
