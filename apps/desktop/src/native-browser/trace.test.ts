import { expect, test } from "bun:test";
import { lineTrace, traceCdp, type TraceDetails } from "./trace.ts";

function recorder() {
  const events: { event: string; details?: TraceDetails }[] = [];

  return {
    events,
    trace: (event: string, details?: TraceDetails) => events.push({ event, details }),
  };
}

test("input and navigation are traced with their outcome and time; quiet reads are not", () => {
  const { events, trace } = recorder();
  let clock = 0;
  const cdp = traceCdp(trace, () => clock);

  cdp.received(
    JSON.stringify({
      id: 1,
      method: "Input.dispatchMouseEvent",
      params: { type: "mousePressed", x: 10, y: 20 },
      sessionId: "S",
    }),
  );
  cdp.received(JSON.stringify({ id: 2, method: "Accessibility.getFullAXTree", sessionId: "S" }));
  clock = 12;
  cdp.sent(JSON.stringify({ id: 1, result: {}, sessionId: "S" }));
  cdp.sent(JSON.stringify({ id: 2, result: { nodes: [] }, sessionId: "S" }));

  expect(events).toEqual([
    {
      event: "cdp.ok",
      details: {
        method: "Input.dispatchMouseEvent",
        type: "mousePressed",
        x: 10,
        y: 20,
        ms: 12,
        error: undefined,
      },
    },
  ]);
});

test("every failed command is traced, and so is the driver losing its target", () => {
  const { events, trace } = recorder();
  const cdp = traceCdp(trace, () => 0);

  cdp.received(JSON.stringify({ id: 7, method: "Runtime.evaluate", sessionId: "S" }));
  cdp.sent(JSON.stringify({ id: 7, error: { code: -32000, message: "The user has control" } }));
  cdp.sent(JSON.stringify({ method: "Target.detachedFromTarget", params: { sessionId: "S" } }));
  cdp.sent("not json");

  expect(
    events.map((each) => [each.event, each.details?.["method"], each.details?.["error"]]),
  ).toEqual([
    ["cdp.failed", "Runtime.evaluate", "The user has control"],
    ["cdp.event", "Target.detachedFromTarget", undefined],
  ]);
});

test("a line trace writes one timestamped line per event", () => {
  const lines: string[] = [];

  lineTrace(
    (line) => lines.push(line),
    () => new Date(0),
  )("owner", { chat: "c", owner: "user" });
  expect(lines).toEqual([
    '[native-browser] 1970-01-01T00:00:00.000Z owner {"chat":"c","owner":"user"}',
  ]);
});
