import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import { cadenceCron, nextRunAt, ScheduleConfig, scheduleProblem, spreadOf } from "./schedule.ts";

const at = (iso: string) => new Date(iso);

describe("scheduleProblem", () => {
  test("accepts five fields in a valid zone", () => {
    expect(scheduleProblem({ cron: "0 9 * * 1", timezone: "Europe/London" })).toBeNull();
    expect(scheduleProblem({ cron: "*/15 * * * *", timezone: "UTC" })).toBeNull();
  });

  test("refuses runs closer than 15 minutes", () => {
    expect(scheduleProblem({ cron: "*/5 * * * *", timezone: "UTC" })).toBe(
      "A schedule cannot run more often than every 15 minutes.",
    );
    expect(scheduleProblem({ cron: "0,10 * * * *", timezone: "UTC" })).toBe(
      "A schedule cannot run more often than every 15 minutes.",
    );
  });

  test("refuses other field counts, bad expressions and bad zones", () => {
    expect(scheduleProblem({ cron: "0 0 9 * * 1", timezone: "UTC" })).toBe(
      "Use five fields: minute, hour, day of month, month, day of week.",
    );
    expect(scheduleProblem({ cron: "61 * * * *", timezone: "UTC" })).toBe(
      "That is not a valid cron expression.",
    );
    expect(scheduleProblem({ cron: "0 9 * * *", timezone: "Mars/Olympus" })).toBe(
      "Use an IANA time zone, such as Europe/London.",
    );
    expect(scheduleProblem({ every: "day", timezone: "Nowhere/City" })).toBe(
      "Use an IANA time zone, such as Europe/London.",
    );
  });

  test("the schema runs the same check", () => {
    const decode = Schema.decodeUnknownResult(ScheduleConfig);

    expect(Result.isSuccess(decode({ every: "week", timezone: "UTC" }))).toBe(true);
    expect(Result.isSuccess(decode({ cron: "* * * * *", timezone: "UTC" }))).toBe(false);
    expect(Result.isSuccess(decode({ every: "minute", timezone: "UTC" }))).toBe(false);
  });
});

describe("cadenceCron", () => {
  test("spreads by an FNV-1a hash of the workflow ID, the same every time", () => {
    expect(spreadOf("")).toBe(0x811c9dc5);
    expect(cadenceCron("day", "wfl_abc")).toBe(cadenceCron("day", "wfl_abc"));

    const spread = spreadOf("wfl_abc");
    const minute = spread % 60;
    const hour = Math.floor(spread / 60) % 24;
    const weekday = Math.floor(spread / 1440) % 7;

    expect(cadenceCron("hour", "wfl_abc")).toBe(`${minute} * * * *`);
    expect(cadenceCron("day", "wfl_abc")).toBe(`${minute} ${hour} * * *`);
    expect(cadenceCron("week", "wfl_abc")).toBe(`${minute} ${hour} * * ${weekday}`);
  });

  test("different workflows land on different minutes", () => {
    const minutes = new Set(
      Array.from({ length: 50 }, (_, index) => cadenceCron("hour", `wfl_${index}`)),
    );

    expect(minutes.size).toBeGreaterThan(20);
  });
});

describe("nextRunAt", () => {
  test("is strictly after the given time", () => {
    const config = { cron: "0 9 * * *", timezone: "UTC" };

    expect(nextRunAt(config, at("2026-11-28T08:00:00Z"), "wfl")?.toISOString()).toBe(
      "2026-11-28T09:00:00.000Z",
    );
    expect(nextRunAt(config, at("2026-11-28T09:00:00Z"), "wfl")?.toISOString()).toBe(
      "2026-11-29T09:00:00.000Z",
    );
  });

  test("reads the cron in the schedule's zone", () => {
    const config = { cron: "0 9 * * *", timezone: "America/New_York" };

    expect(nextRunAt(config, at("2026-11-28T00:00:00Z"), "wfl")?.toISOString()).toBe(
      "2026-11-28T14:00:00.000Z",
    );
  });

  test("keeps the local time across a spring change", () => {
    const config = { cron: "0 9 * * *", timezone: "Europe/London" };

    // 29 March 2026: London moves from GMT to BST.
    expect(nextRunAt(config, at("2026-03-28T12:00:00Z"), "wfl")?.toISOString()).toBe(
      "2026-03-29T08:00:00.000Z",
    );
  });

  test("a time the zone repeats in the autumn runs once", () => {
    const config = { cron: "30 1 * * *", timezone: "Europe/London" };
    // 25 October 2026: 01:30 happens twice in London.
    const first = nextRunAt(config, at("2026-10-25T00:00:00Z"), "wfl");
    const second = first ? nextRunAt(config, first, "wfl") : null;

    expect(first?.toISOString()).toBe("2026-10-25T00:30:00.000Z");
    expect(second?.toISOString()).toBe("2026-10-26T01:30:00.000Z");
  });

  test("a cadence runs at its spread minute", () => {
    const config = { every: "hour", timezone: "UTC" } as const;
    const next = nextRunAt(config, at("2026-11-28T10:00:00Z"), "wfl_abc");

    expect(next?.getUTCMinutes()).toBe(spreadOf("wfl_abc") % 60);
  });
});
