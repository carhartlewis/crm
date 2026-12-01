import { expect, test } from "bun:test";
import {
  boxCentre,
  coalesceInput,
  decodeFrame,
  encodeFrame,
  pointerTargets,
  streamInputs,
  viewerMessage,
  type ViewerInput,
} from "./browser-stream.ts";

/** The single stream input a mouse, wheel or key input becomes. */
const one = (input: ViewerInput) => streamInputs(input)[0];

const header = { seq: 7, tab: "T1", width: 1280, height: 800, at: 1 };

test("a frame round-trips: header and JPEG bytes", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
  const decoded = decodeFrame(encodeFrame(header, jpeg));

  expect(decoded?.header).toEqual(header);
  expect([...(decoded?.jpeg ?? [])]).toEqual([...jpeg]);
});

test("anything but a frame decodes to null", () => {
  expect(decodeFrame(new TextEncoder().encode('{"t":"ack"}'))).toBeNull();
  expect(decodeFrame(new Uint8Array([0, 0]))).toBeNull();
  // A header length past the data.
  expect(decodeFrame(new Uint8Array([0, 0, 0, 99, 1]))).toBeNull();
});

test("pane input maps to agent-browser's stream input", () => {
  expect(
    one({
      type: "mouse",
      event: "pressed",
      x: 10,
      y: 20,
      button: "left",
      clickCount: 1,
      modifiers: 0,
    }),
  ).toEqual({
    type: "input_mouse",
    eventType: "mousePressed",
    x: 10,
    y: 20,
    button: "left",
    clickCount: 1,
    modifiers: 0,
  });
  expect(one({ type: "wheel", x: 1, y: 2, deltaX: 0, deltaY: 120 })).toMatchObject({
    eventType: "mouseWheel",
    deltaY: 120,
  });
  expect(
    one({
      type: "key",
      event: "down",
      key: "Enter",
      code: "Enter",
      text: "\r",
      modifiers: 0,
    }),
  ).toMatchObject({ eventType: "keyDown", key: "Enter", text: "\r" });
  expect(one({ type: "key", event: "down", key: "Backspace", modifiers: 0 })).toMatchObject({
    eventType: "rawKeyDown",
    key: "Backspace",
  });
  // One character per input: Chromium inserts nothing for a multi-character `char`.
  expect(streamInputs({ type: "text", text: "hi" })).toEqual([
    { type: "input_keyboard", eventType: "char", text: "h" },
    { type: "input_keyboard", eventType: "char", text: "i" },
  ]);
});

const move = (x: number): ViewerInput => ({
  type: "mouse",
  event: "moved",
  x,
  y: 0,
  button: "none",
  clickCount: 0,
  modifiers: 0,
});

const wheel = (deltaY: number): ViewerInput => ({ type: "wheel", x: 0, y: 0, deltaX: 0, deltaY });

test("moves keep only the newest; same-direction wheel deltas add up; presses stay", () => {
  let waiting: ViewerInput[] = [];

  for (const input of [move(1), move(2), wheel(10), wheel(20), wheel(-5)])
    waiting = coalesceInput(waiting, input);

  expect(waiting).toEqual([move(2), wheel(30), wheel(-5)]);
});

test("the cursor targets the elements and points an agent command acts on", () => {
  expect(pointerTargets(["click", "@e1"])).toEqual([
    { kind: "element", target: "@e1", phase: "click" },
  ]);
  expect(pointerTargets(["fill", "@e2", "hello"])).toEqual([
    { kind: "element", target: "@e2", phase: "move" },
  ]);
  expect(pointerTargets(["drag", "@e1", "@e3"])).toHaveLength(2);
  expect(pointerTargets(["mouse", "move", "10", "20"])).toEqual([
    { kind: "point", x: 10, y: 20, phase: "move" },
  ]);
  expect(pointerTargets(["open", "https://example.com"])).toEqual([]);
  expect(pointerTargets(["click", "--help"])).toEqual([]);
});

test("an element's box centre comes from get box", () => {
  expect(
    boxCentre(JSON.stringify({ success: true, data: { x: 8, y: 278, width: 34, height: 20 } })),
  ).toEqual({ x: 25, y: 288 });
  expect(boxCentre("not json")).toBeNull();
});

test("the pane can't send an unbounded or unknown message", () => {
  expect(viewerMessage.safeParse({ t: "config", maxFps: 500 }).success).toBe(false);
  expect(
    viewerMessage.safeParse({ t: "input", input: { type: "text", text: "x".repeat(10001) } })
      .success,
  ).toBe(false);
  expect(viewerMessage.safeParse({ t: "eval", script: "x" }).success).toBe(false);
});
