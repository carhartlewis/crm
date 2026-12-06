import { describe, expect, test } from "bun:test";
import type { VendorDocumentState } from "@comp/compliance/adapters";
import { CLOCK_EVENTS } from "@comp/core/events";
import { planClock } from "../hub/clock.ts";
import { reportFacts } from "./vendor-report-tasks.ts";

const DAY_MS = 86_400_000;
const now = new Date("2026-12-03T12:00:00.000Z");
const days = (count: number) => new Date(now.getTime() + count * DAY_MS);

describe("the report clock (8.9, 9.3 step 7)", () => {
  const row = {
    kind: "report_valid_until" as const,
    id: "vdc_1",
    workspaceId: "wsp_1",
    documentKind: "soc2_type2",
    at: days(30),
  };

  test("expiring 30 days before valid_until, with the report dedupe key", () => {
    expect(planClock([row], [], new Date(now.getTime() - 300_000), now)).toEqual([
      {
        workspaceId: "wsp_1",
        type: "vendor_document.expiring",
        subjectId: "vdc_1",
        payload: { kind: "soc2_type2" },
        dedupeKey: `report:vdc_1:expiring:${days(30).toISOString()}`,
      },
    ]);
  });

  test("expired on the date; nothing outside the window", () => {
    const expired = planClock([{ ...row, at: now }], [], new Date(now.getTime() - 1), now);

    expect(expired.map((event) => event.type)).toEqual(["vendor_document.expired"]);
    expect(planClock([row], [], days(-2), days(-1))).toEqual([]);
  });

  test("both report events record with a clock dedupe key", () => {
    expect(CLOCK_EVENTS["vendor_document.expiring"]).toBe("report");
    expect(CLOCK_EVENTS["vendor_document.expired"]).toBe("report");
  });
});

const report = (overrides: Partial<VendorDocumentState>): VendorDocumentState => ({
  id: "vdc_1",
  kind: "soc2_type2",
  periodStart: null,
  periodEnd: null,
  validUntil: days(200),
  opinion: "unqualified",
  scopeCoversService: null,
  ...overrides,
});

describe("the report part of the vendor review task", () => {
  test("the latest SOC 2 or ISO report and until when it is acceptable", () => {
    expect(reportFacts([report({})], now)).toEqual({
      kind: "soc2_type2",
      validUntil: days(200),
      acceptableUntil: days(200),
    });
    expect(reportFacts([report({ opinion: "qualified" })], now)?.acceptableUntil).toBeNull();
  });

  test("letters only, or no dates, give no report facts", () => {
    expect(reportFacts([report({ kind: "pentest_letter" })], now)).toBeNull();
    expect(reportFacts([report({ validUntil: null })], now)).toBeNull();
  });
});
