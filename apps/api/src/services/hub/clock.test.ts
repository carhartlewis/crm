import { describe, expect, test } from "bun:test";
import { CLOCK_EVENTS } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { closedDay, planClock } from "./clock.ts";
import { makeHub } from "./hub-core.ts";
import { createMemoryHubStore } from "./hub-store-memory.ts";
import type { ClockRow } from "./hub-store.ts";

const WS = "ws_clock";
const DAY = 86_400_000;
const NOW = new Date("2026-12-03T10:00:00Z");
const HOUR_AGO = new Date(NOW.getTime() - 60 * 60_000);
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const ids = {
  signal: createId(ID_PREFIXES.control_signal),
  evidence: createId(ID_PREFIXES.evidence),
  check: createId(ID_PREFIXES.person_check),
  policy: createId(ID_PREFIXES.policy),
  vendor: createId(ID_PREFIXES.vendor),
  acceptance: createId(ID_PREFIXES.risk_acceptance),
  risk: createId(ID_PREFIXES.risk),
};

/** One row of each time column, each with a moment in the last hour. */
const rows: ClockRow[] = [
  { kind: "signal_fix_by", id: ids.signal, workspaceId: WS, at: at(-60_000), severity: "high" },
  // A yearly item is due soon 30 days before it lapses.
  {
    kind: "evidence_valid_until",
    id: ids.evidence,
    workspaceId: WS,
    at: at(30 * DAY - 60_000),
    frequency: "yearly",
  },
  {
    kind: "person_check_valid_until",
    id: ids.check,
    workspaceId: WS,
    at: at(-60_000),
    checkKind: "background_check",
  },
  { kind: "policy_next_review", id: ids.policy, workspaceId: WS, at: at(-60_000) },
  { kind: "vendor_review_due", id: ids.vendor, workspaceId: WS, at: at(-60_000) },
  {
    kind: "risk_acceptance_expires",
    id: ids.acceptance,
    workspaceId: WS,
    at: at(14 * DAY - 60_000),
    riskId: ids.risk,
  },
];

describe("the clock (spec 8.9)", () => {
  test("each time column's moment in the window becomes one event with its dedupe key", () => {
    const events = planClock(rows, [], HOUR_AGO, NOW);

    expect(events.map((event) => [event.type, event.payload, event.dedupeKey])).toEqual([
      [
        "control_signal.overdue",
        { severity: "high" },
        `overdue:${ids.signal}:2026-12-03T09:59:00.000Z`,
      ],
      [
        "evidence.due",
        { kind: "due_soon" },
        `due:${ids.evidence}:due_soon:2027-01-02T09:59:00.000Z`,
      ],
      [
        "person_check.expired",
        { kind: "background_check" },
        `check:${ids.check}:2026-12-03T09:59:00.000Z`,
      ],
      [
        "policy.review_due",
        { kind: "overdue" },
        `review:${ids.policy}:overdue:2026-12-03T09:59:00.000Z`,
      ],
      [
        "vendor.review_due",
        { kind: "overdue" },
        `vendor_review:${ids.vendor}:2026-12-03T09:59:00.000Z`,
      ],
      [
        "risk_acceptance.expiring",
        { riskId: ids.risk },
        `acceptance:${ids.acceptance}:expiring:2026-12-17T09:59:00.000Z`,
      ],
    ]);
  });

  test("moments outside the window, and `once` items, emit nothing", () => {
    expect(
      planClock(
        [
          {
            kind: "signal_fix_by",
            id: ids.signal,
            workspaceId: WS,
            at: at(60_000),
            severity: null,
          },
          { kind: "signal_fix_by", id: ids.signal, workspaceId: WS, at: HOUR_AGO, severity: null },
          {
            kind: "evidence_valid_until",
            id: ids.evidence,
            workspaceId: WS,
            at: at(5 * DAY),
            frequency: "once",
          },
        ],
        [],
        HOUR_AGO,
        NOW,
      ),
    ).toEqual([]);
  });

  test("the day closes after 00:05 UTC, for yesterday", () => {
    expect(closedDay(new Date("2026-12-03T00:04:59Z"))).toBeNull();
    expect(closedDay(new Date("2026-12-03T00:05:00Z"))).toBe("2026-12-02");
    expect(planClock([], [WS], HOUR_AGO, NOW)).toEqual([
      {
        workspaceId: WS,
        type: "workspace.day_closed",
        subjectId: WS,
        payload: { day: "2026-12-02" },
        dedupeKey: `day:${WS}:2026-12-02`,
      },
    ]);
  });

  test("every event the clock records has a dedupe key pattern (spec 8.6)", () => {
    const events = planClock(
      [
        ...rows,
        {
          kind: "evidence_valid_until",
          id: ids.evidence,
          workspaceId: WS,
          at: at(-1),
          frequency: "monthly",
        },
        {
          kind: "risk_acceptance_expires",
          id: ids.acceptance,
          workspaceId: WS,
          at: at(-1),
          riskId: ids.risk,
        },
        {
          kind: "report_valid_until",
          id: "vdc_expired",
          workspaceId: WS,
          at: at(-1),
          documentKind: "soc2_type2",
        },
        { kind: "device_last_check_in", id: "dev_stale", workspaceId: WS, at: at(-7 * DAY - 1) },
        {
          kind: "report_valid_until",
          id: "vdc_expiring",
          workspaceId: WS,
          at: at(30 * DAY - 1),
          documentKind: "iso27001",
        },
      ],
      [WS],
      HOUR_AGO,
      NOW,
    );

    const types: string[] = [...new Set(events.map((event) => event.type))];

    expect(types.toSorted()).toEqual(Object.keys(CLOCK_EVENTS).toSorted());

    for (const event of events) expect(event.dedupeKey).toBeTruthy();
  });

  test("a window read twice records nothing new", async () => {
    const memory = createMemoryHubStore({ now: () => NOW.getTime() });

    for (const row of rows) memory.addClockRow(row);

    memory.addDayWorkspace(WS);

    let wakes = 0;

    const hub = makeHub({
      store: memory.store,
      listeners: [],
      writers: () => ({}),
      jobs: {
        deliver: async () => {},
        reconcile: async () => {},
        wake: async () => {
          wakes += 1;
        },
      },
      runs: null,
      newId: (kind) => createId(ID_PREFIXES[kind]),
      now: () => NOW.getTime(),
      log: () => {},
    });

    expect(await hub.clock()).toBe(7);
    expect(await hub.clock()).toBe(0);
    expect(memory.events()).toHaveLength(7);
    expect(wakes).toBe(1);
  });
});
