import { describe, expect, test } from "bun:test";
import type { SessionStreamEvent } from "eve/client";
import { waitsOnStarter as waitsOn } from "./reader-turn.ts";

/** The events as the reader's history holds them. */
const waitsOnStarter = (events: readonly object[], turnId: string) =>
  // SAFETY: stand-ins for eve's stream events; the helper reads only `type` and `data.turnId`.
  waitsOn(events as readonly SessionStreamEvent[], turnId);

const started = { type: "turn.started", data: { turnId: "t1", cause: {}, follows: null } };
const call = { type: "call.requested", data: { callId: "c1", input: null } };
const paused = { type: "turn.paused", data: { turnId: "t1", awaiting: [] } };
const run = { type: "model.requested", data: { runId: "run_1", owner: { turnId: "t1" } } };

describe("a shared chat's turn, as its reader sees it (ADR 0066)", () => {
  test("waits on the starter from its pause until it goes on", () => {
    expect(waitsOnStarter([started, call], "t1")).toBe(false);
    expect(waitsOnStarter([started, call, paused], "t1")).toBe(true);
    // Usage and context records after the pause don't mean the turn went on.
    expect(waitsOnStarter([started, call, paused, { type: "usage.recorded" }], "t1")).toBe(true);
    expect(waitsOnStarter([started, call, paused, run], "t1")).toBe(false);
  });

  test("another turn's pause, or no events, is not a wait", () => {
    expect(waitsOnStarter([started, { ...paused, data: { turnId: "t0" } }], "t1")).toBe(false);
    expect(waitsOnStarter([], "t1")).toBe(false);
  });
});
