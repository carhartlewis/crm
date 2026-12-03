import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import {
  EMITTABLE_EVENTS,
  EVENT_LABELS,
  emittersOf,
  EVENT_SUBJECTS,
  EVENT_TYPES,
  isEmittableEvent,
  matchTriggers,
  WorkflowEventPayload,
} from "./events.ts";
import { RUNNER_EMITTABLE_EVENTS } from "./runner/constants.ts";

describe("event catalog", () => {
  test("every event has a subject and a label", () => {
    for (const type of EVENT_TYPES) {
      expect(EVENT_SUBJECTS[type]).toBeDefined();
      expect(EVENT_LABELS[type]).toStartWith("When ");
    }
  });

  test("steps may emit only the research and fill events", () => {
    expect(isEmittableEvent("company.researched")).toBe(true);
    expect(isEmittableEvent("company.created")).toBe(false);
  });

  test("the emittable list is the catalog's events with emitters", () => {
    expect(EVENT_TYPES.filter((type) => emittersOf(type).length > 0)).toEqual([
      ...EMITTABLE_EVENTS,
    ]);
  });

  test("the runner's copy of the emittable list matches", () => {
    expect(RUNNER_EMITTABLE_EVENTS).toEqual([...EMITTABLE_EVENTS]);
  });

  test("the payload holds IDs only", () => {
    const decode = Schema.decodeUnknownResult(WorkflowEventPayload);

    expect(
      Result.isSuccess(
        decode({
          type: "deal.stage_changed",
          subjectId: "del_1",
          actorUserId: null,
          occurredAt: "2026-11-28T10:00:00.000Z",
        }),
      ),
    ).toBe(true);
    expect(Result.isSuccess(decode({ type: "deal.deleted", subjectId: "del_1" }))).toBe(false);
  });
});

describe("matchTriggers", () => {
  const triggers = [
    { id: "wft_1", type: "event", enabled: true, config: { event: "company.created" } },
    { id: "wft_2", type: "event", enabled: false, config: { event: "company.created" } },
    { id: "wft_3", type: "event", enabled: true, config: { event: "contact.created" } },
    { id: "wft_4", type: "schedule", enabled: true, config: {} },
    { id: "wft_5", type: "event", enabled: true, config: { event: "company.created" } },
  ] as const;

  test("returns the enabled event triggers of the same type, in order", () => {
    expect(matchTriggers({ type: "company.created" }, triggers)).toEqual(["wft_1", "wft_5"]);
    expect(matchTriggers({ type: "deal.created" }, triggers)).toEqual([]);
  });
});
