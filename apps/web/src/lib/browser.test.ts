import { expect, test } from "bun:test";
import { browserCallTurn, browserViewport, stepZoom } from "./browser.ts";

const call = (name: string, at: string) => ({
  type: "call.requested",
  data: { callId: "c1", owner: {}, capability: { kind: "tool", name } },
  scope: { turnId: "t1" },
  meta: { at },
});

test("a new browser call opens the pane once for its turn", () => {
  const since = Date.parse("2026-11-30T10:00:00Z");

  expect(browserCallTurn(call("browser", "2026-11-30T10:00:01Z"), since)).toBe("t1");
  expect(browserCallTurn(call("browser", "2026-11-30T09:59:59Z"), since)).toBeNull();
  expect(browserCallTurn(call("web_search", "2026-11-30T10:00:01Z"), since)).toBeNull();
  expect(browserCallTurn({ type: "call.started" }, since)).toBeNull();
});

test("Fit lays the page out at the pane's size divided by the zoom", () => {
  expect(browserViewport({ width: 860, height: 1240 }, { fit: "pane", zoom: 1 }, 2)).toEqual({
    width: 860,
    height: 1240,
    scale: 2,
  });
  expect(browserViewport({ width: 860, height: 1240 }, { fit: "pane", zoom: 0.5 }, 1)).toEqual({
    width: 1720,
    height: 2480,
    scale: 0.5,
  });
});

test("Desktop keeps 1280×800 and draws it at the pane's width", () => {
  expect(browserViewport({ width: 640, height: 900 }, { fit: "desktop", zoom: 2 }, 2)).toEqual({
    width: 1280,
    height: 800,
    scale: 1,
  });
});

test("zoom steps stop at either end", () => {
  expect(stepZoom(1, 1)).toBe(1.1);
  expect(stepZoom(2, 1)).toBe(2);
  expect(stepZoom(0.5, -1)).toBe(0.5);
});
