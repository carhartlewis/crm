import { describe, expect, test } from "bun:test";
import { EVENT_TYPES, isEventType, MAX_EVENT_DEPTH } from "@comp/core/events";
import { LISTENER_ID } from "@comp/core/events/listener";
import { longestChain } from "../loop.ts";
import { hubListeners, LISTENER_SPECS } from "./index.ts";

/** Entries by id, so two registries compare whatever their order. */
function sorted<T extends { readonly id: string }>(entries: readonly T[]) {
  return entries.toSorted((a, b) => a.id.localeCompare(b.id));
}

// The listeners the hub runs. The walk reads only ids, events and emits, so nothing below is
// reached.
const LISTENERS = hubListeners({
  controlLink: {
    // SAFETY: never reached, as above.
    db: {} as never,
    jev: null,
    cache: { get: async () => null, set: async () => {} },
  },
  vendorReports: {
    // SAFETY: never reached, as above.
    db: {} as never,
    files: { read: async () => null },
    reader: null,
    cache: { get: async () => null, set: async () => {} },
  },
  policyDraft: {
    // SAFETY: never reached, as above.
    db: {} as never,
    sessions: null,
  },
  taskWords: {
    // SAFETY: never reached, as above.
    db: {} as never,
    writer: null,
  },
});

describe("the listener registry (spec 8.3)", () => {
  test("holds every listener of spec 8.4 that has landed", () => {
    expect(LISTENERS.map((listener) => listener.id).toSorted()).toEqual([
      "control-link",
      "control-state",
      "evidence",
      "people-directory",
      "policy-draft",
      "policy-drift",
      "risks",
      "score-history",
      "signals",
      "task-words",
      "tasks",
      "trust-claims",
      "vendor-reports",
    ]);
  });

  test("LISTENER_SPECS holds every listener's id, version and events (ADR 0057)", () => {
    expect(
      sorted(LISTENER_SPECS).map(({ id, version, events }) => ({ id, version, events })),
    ).toEqual(sorted(LISTENERS).map(({ id, version, events }) => ({ id, version, events })));
  });

  test("ids are unique and kebab case", () => {
    const ids = LISTENERS.map((listener) => listener.id);

    expect(new Set(ids).size).toBe(ids.length);

    for (const id of ids) expect(id).toMatch(LISTENER_ID);
  });

  test("every event and emit is in the catalog, and versions are positive", () => {
    for (const listener of LISTENERS) {
      expect(listener.events.filter((type) => !isEventType(type))).toEqual([]);
      expect(listener.emits.filter((type) => !isEventType(type))).toEqual([]);
      expect(listener.events.length).toBeGreaterThan(0);
      expect(Number.isInteger(listener.version) && listener.version > 0).toBe(true);
    }
  });

  test("no chain without a repeated event type reaches the depth cap (spec 8.2)", () => {
    const { depth } = longestChain(LISTENERS, EVENT_TYPES);

    expect(depth).toBeLessThan(MAX_EVENT_DEPTH);
  });
});

describe("the loop walk", () => {
  // The chain of spec 8.2, with the listeners of spec 8.4 reduced to their edges.
  const spec = [
    { id: "risks", events: ["control.state_changed"], emits: ["risk.updated"] },
    { id: "signals", events: ["risk.created", "risk.updated"], emits: ["control_signal.changed"] },
    { id: "evidence", events: ["control_signal.changed"], emits: ["evidence_proof.added"] },
    { id: "control-state", events: ["evidence_proof.added"], emits: ["control.state_changed"] },
    { id: "tasks", events: ["control_signal.changed"], emits: ["task.created"] },
  ] as const;

  test("finds the longest chain without a repeated type, and stops at a repeat", () => {
    expect(longestChain(spec, ["risk.created"])).toEqual({
      depth: 4,
      chain: [
        "risk.created",
        "control_signal.changed",
        "evidence_proof.added",
        "control.state_changed",
        "risk.updated",
      ],
    });
    expect(longestChain(spec, ["task.created"])).toEqual({ depth: 0, chain: ["task.created"] });
  });
});
