import { describe, expect, test } from "bun:test";
import { Option, Result, Schema } from "effect";
import contract from "../prisma/contract.json";
import {
  ACCEPTANCE_MAX_DAYS,
  acceptanceDayProblem,
  acceptanceExpiresAt,
  acceptanceExpiryProblem,
  COMPLIANCE_SETS,
  isHubProducer,
  isOneOf,
  latestAcceptanceDay,
  TaskProducer,
} from "./index.ts";

const LiteralDefault = Schema.Struct({ kind: Schema.Literal("literal"), value: Schema.String });

const tables = contract.storage.namespaces.public.entries.table;

const columnOf = (path: string) => {
  const [table, column] = path.split(".");
  const entry = Object.entries(tables).find(([name]) => name === table)?.[1];

  return entry && column
    ? Object.entries(entry.columns).find(([name]) => name === column)?.[1]
    : undefined;
};

describe("compliance value sets", () => {
  test("each names a text column, and a column default is one of its values", () => {
    for (const [path, set] of Object.entries(COMPLIANCE_SETS)) {
      const column = columnOf(path);

      expect(column?.dataType).toBe("pg/text");

      const fallback = Schema.decodeUnknownOption(LiteralDefault)(
        column && "default" in column ? column.default : undefined,
      );

      if (Option.isSome(fallback)) expect(isOneOf(set.values, fallback.value.value)).toBe(true);
    }
  });

  test("task producers are member, agent, workflow or a hub listener", () => {
    const decode = Schema.decodeUnknownResult(TaskProducer);

    for (const producer of ["member", "agent", "workflow", "hub:tasks", "hub:control-state"]) {
      expect(Result.isSuccess(decode(producer))).toBe(true);
    }

    for (const producer of ["hub:", "hub:Tasks", "system"]) {
      expect(Result.isFailure(decode(producer))).toBe(true);
    }

    expect(isHubProducer("hub:tasks")).toBe(true);
    expect(isHubProducer("member")).toBe(false);
  });
});

/** The calendar day after a local day. */
function nextDay(day: string) {
  const date = new Date(`${day}T12:00:00`);

  date.setDate(date.getDate() + 1);

  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

describe("acceptance expiry (spec 4.8)", () => {
  test("every day the form offers is one the API accepts, in any time zone", () => {
    const zone = process.env["TZ"];

    try {
      for (const tz of ["America/New_York", "UTC", "Pacific/Auckland", "Pacific/Honolulu"]) {
        process.env["TZ"] = tz;

        for (const at of ["2026-12-03T15:00:00Z", "2026-12-03T23:30:00Z", "2026-12-04T04:59:30Z"]) {
          const now = new Date(at);
          const last = latestAcceptanceDay(now);
          // The API checks a little later than the form.
          const later = new Date(now.getTime() + 5_000);

          expect(acceptanceDayProblem(last, now)).toBeNull();
          expect(acceptanceDayProblem(nextDay(last), now)).toBe("too_late");
          expect(acceptanceExpiryProblem(acceptanceExpiresAt(last, now), later)).toBeNull();
          expect(acceptanceExpiryProblem(acceptanceExpiresAt(nextDay(last), now), later)).toBe(
            "too_late",
          );
        }
      }
    } finally {
      if (zone === undefined) delete process.env["TZ"];
      else process.env["TZ"] = zone;
    }
  });

  test("an expiry is after now and at most 365 days away, less a minute", () => {
    const now = new Date("2026-12-03T10:00:00Z");
    const days = ACCEPTANCE_MAX_DAYS * 86_400_000;

    expect(acceptanceExpiryProblem(now, now)).toBe("past");
    expect(acceptanceDayProblem("2026-12-03", new Date("2026-12-03T12:00:00"))).toBe("past");
    expect(acceptanceDayProblem("2026-12-04", new Date("2026-12-03T12:00:00"))).toBeNull();
    expect(acceptanceExpiryProblem(new Date(now.getTime() + days - 60_000), now)).toBeNull();
    expect(acceptanceExpiryProblem(new Date(now.getTime() + days), now)).toBe("too_late");
  });
});
