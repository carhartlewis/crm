import { describe, expect, it } from "bun:test";
import { SCHEDULE_COPY, scheduleLabel as label, type ScheduleCopy } from "./schedule-label";

const copy = (): ScheduleCopy => ({
  days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  everyMinutes: (n) => `Every ${n} minutes`,
  everyHours: (n) => `Every ${n} hours`,
  daily: (t, tz) => `Every day at ${t} ${tz}`,
  weekdays: (t, tz) => `Weekdays at ${t} ${tz}`,
  weekly: (d, t, tz) => `Every ${d} at ${t} ${tz}`,
  monthly: (d, t, tz) => `Day ${d} of each month at ${t} ${tz}`,
  cadence: { hour: "Every hour", day: "Every day", week: "Every week" },
  nthWeekday: (n, d, t, tz) =>
    `${["First", "Second", "Third", "Fourth"][n - 1]} ${d} of each month at ${t} ${tz}`,
  lastDayOfMonth: (t, tz) => `Last day of each month at ${t} ${tz}`,
  lastDayOfQuarter: (t, tz) => `Last day of each quarter at ${t} ${tz}`,
  quarterDay: (d, t, tz) => `Day ${d} of each quarter at ${t} ${tz}`,
});

const scheduleLabel = (cron: string, zone: string, every?: "hour" | "day" | "week") =>
  label(cron, zone, copy(), every);

describe("scheduleLabel", () => {
  it.each([
    ["*/15 * * * *", "UTC", "Every 15 minutes"],
    ["0 */6 * * *", "UTC", "Every 6 hours"],
    ["0 9 * * *", "Berlin", "Every day at 9:00 Berlin"],
    ["5 18 * * 1-5", "UTC", "Weekdays at 18:05 UTC"],
    ["0 9 * * 1", "UTC", "Every Monday at 9:00 UTC"],
    ["30 7 15 * *", "UTC", "Day 15 of each month at 7:30 UTC"],
    ["0 9 * * 1#1", "UTC", "First Monday of each month at 9:00 UTC"],
    ["30 8 * * 5#3", "Berlin", "Third Friday of each month at 8:30 Berlin"],
    ["0 9 L * *", "UTC", "Last day of each month at 9:00 UTC"],
    ["0 9 L 3,6,9,12 *", "UTC", "Last day of each quarter at 9:00 UTC"],
    ["0 9 1 1,4,7,10 *", "UTC", "Day 1 of each quarter at 9:00 UTC"],
    ["0 9 15 1,4,7,10 *", "UTC", "Day 15 of each quarter at 9:00 UTC"],
  ])("%s reads as a short sentence", (cron, zone, text) => {
    expect(scheduleLabel(cron, zone)).toBe(text);
  });

  it("keeps any other schedule as written", () => {
    expect(scheduleLabel("0 9 1 6 *", "UTC")).toBe("0 9 1 6 * UTC");
  });

  it("keeps a shape as written when the copy has no words for it", () => {
    const bare: ScheduleCopy = {
      ...copy(),
      nthWeekday: undefined,
      lastDayOfMonth: undefined,
    };

    expect(label("0 9 * * 1#1", "UTC", bare)).toBe("0 9 * * 1#1 UTC");
    expect(label("0 9 L * *", "UTC", bare)).toBe("0 9 L * * UTC");
  });

  it("uses the English copy when none is given", () => {
    expect(label("0 9 * * 1", "UTC")).toBe("Every Monday at 9:00 UTC");
    expect(label("0 9 * * *", "UTC", SCHEDULE_COPY, "week")).toBe("Every week");
  });

  it("keeps an expression it cannot read as written", () => {
    expect(scheduleLabel("0 25 * * *", "UTC")).toBe("0 25 * * * UTC");
    expect(scheduleLabel("not a cron", "UTC")).toBe("not a cron UTC");
  });
});

describe("scheduleLabel with a cadence", () => {
  it.each([
    ["hour", "Every hour"],
    ["day", "Every day"],
    ["week", "Every week"],
  ] as const)("%s reads as the cadence alone", (every, text) => {
    expect(scheduleLabel("37 4 * * 3", "Berlin", every)).toBe(text);
  });
});
