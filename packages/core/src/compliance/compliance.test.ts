import { describe, expect, test } from "bun:test";
import { Option, Result, Schema } from "effect";
import contract from "../prisma/contract.json";
import {
  ACCEPTANCE_MAX_DAYS,
  acceptanceDayProblem,
  acceptanceExpiresAt,
  acceptanceExpiryProblem,
  COMPLIANCE_SETS,
  customEvidenceCode,
  customFrameworkKey,
  isCustomControlCode,
  isHubProducer,
  isOneOf,
  latestAcceptanceDay,
  nextCustomControlCode,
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

describe("custom structure codes (ADR 0067)", () => {
  test("a custom control code never has the shape of an SCF id", () => {
    for (const code of ["CUSTOM-1", "ACME-SEC-01", "HR.ONBOARD", "A1", "IAC_02", "ACME-01.X"]) {
      expect(isCustomControlCode(code)).toBe(true);
    }

    for (const code of ["IAC-02", "GOV-04.2", "HRS-08.2.1", "AAT-10"]) {
      expect(isCustomControlCode(code)).toBe(false);
    }

    // Lowercase, spaces, a leading mark, one character, and more than 32.
    for (const code of ["custom-1", "MY CODE", "-ACME", "A", "A".repeat(33)]) {
      expect(isCustomControlCode(code)).toBe(false);
    }
  });

  test("generated control codes count up past the highest one held", () => {
    expect(nextCustomControlCode([])).toBe("CUSTOM-1");
    expect(nextCustomControlCode(["IAC-02", "CUSTOM-1", "CUSTOM-7", "CUSTOM-X", "CUSTOM-07"])).toBe(
      "CUSTOM-8",
    );
    expect(isCustomControlCode(nextCustomControlCode(["CUSTOM-41"]))).toBe(true);
  });

  test("a custom framework key is custom- and a slug, numbered on a collision", () => {
    expect(customFrameworkKey("Acme Security Standard", [])).toBe("custom-acme-security-standard");
    expect(customFrameworkKey("  Données — Privé! ", [])).toBe("custom-donnees-prive");
    expect(customFrameworkKey("日本語", [])).toBe("custom-framework");
    expect(customFrameworkKey("Vendor Q", ["soc2", "custom-vendor-q"])).toBe("custom-vendor-q-2");
    expect(customFrameworkKey("Vendor Q", ["custom-vendor-q", "custom-vendor-q-2"])).toBe(
      "custom-vendor-q-3",
    );
    expect(customFrameworkKey("x".repeat(80), []).length).toBeLessThanOrEqual(55);
  });

  test("custom framework keys fit the event key pattern", () => {
    const eventKey = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

    for (const name of ["ISO 27001 (internal)", "--", "A  B", `${"ab-".repeat(30)}c`]) {
      expect(customFrameworkKey(name, [])).toMatch(eventKey);
      expect(customFrameworkKey(name, [customFrameworkKey(name, [])])).toMatch(eventKey);
    }
  });

  test("custom evidence codes count per domain and never look like an ERL code", () => {
    expect(customEvidenceCode("IAC", [])).toBe("E-IAC-C1");
    expect(customEvidenceCode("IAC", ["E-IAC-13", "E-IAC-C1", "E-IAC-C4", "E-GOV-C9"])).toBe(
      "E-IAC-C5",
    );
    expect(customEvidenceCode("CUSTOM", ["E-IAC-C2"])).toBe("E-CUSTOM-C1");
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
