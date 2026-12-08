import { expect, test } from "bun:test";
import type { StepActivityKind } from "./browser-steps.ts";
import {
  type BrowserActivity,
  boxCentre,
  coalesceInput,
  decodeFrame,
  encodeFrame,
  pointerTargets,
  streamInputs,
  viewerMessage,
  viewerUpdate,
  type ViewerInput,
  workerMessage,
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

const activity = {
  run: "a1b2c3d4e5f6",
  id: 3,
  phase: "start",
  kind: "shot",
  tab: "T1",
  label: "Capturing evidence",
  evidence: true,
  fullPage: false,
  ttlMs: 60_000,
  at: 1_700_000_000_000,
} satisfies BrowserActivity;

/** Fields to change in the activity above; `kind` may be one the schema should refuse. */
type ActivityChange = Partial<Omit<BrowserActivity, "kind">> & { kind?: string };

/** Whether the pane and the agent both take the activity, changed by `change`, as a message. */
const parses = (change: ActivityChange) => {
  const message = { t: "activity", activity: { ...activity, ...change } };

  return viewerUpdate.safeParse(message).success && workerMessage.safeParse(message).success;
};

test("the agent and the pane pass on an activity of every kind and phase", () => {
  for (const kind of ["shot", "navigate", "scroll", "tab", "wait"] as const)
    for (const phase of ["start", "end"] as const) expect(parses({ kind, phase })).toBe(true);

  expect(
    parses({ kind: "tab", from: "T0", op: "close", follow: true, label: "Closing Admin console" }),
  ).toBe(true);
  expect(parses({ kind: "scroll", direction: "up", ttlMs: 1500 })).toBe(true);
  expect(parses({ phase: "end", outcome: "failed" })).toBe(true);
});

test("an activity out of bounds is refused", () => {
  expect(parses({ kind: "hover" })).toBe(false);
  expect(parses({ label: "x".repeat(161) })).toBe(false);
  expect(parses({ ttlMs: 199 })).toBe(false);
  expect(parses({ ttlMs: 120_001 })).toBe(false);
  expect(parses({ id: -1 })).toBe(false);
  expect(parses({ id: 1.5 })).toBe(false);
  expect(parses({ tab: "x".repeat(201) })).toBe(false);
  expect(parses({ run: "x".repeat(33) })).toBe(false);
});

test("a pointer still parses as before, and an unknown pointer phase is still refused", () => {
  const pointer = { phase: "click", x: 10, y: 20, sequence: 1, tab: "T1" };

  expect(viewerUpdate.safeParse({ t: "pointer", pointer }).success).toBe(true);
  expect(workerMessage.safeParse({ t: "pointer", pointer }).success).toBe(true);
  expect(
    viewerUpdate.safeParse({ t: "pointer", pointer: { ...pointer, phase: "shot" } }).success,
  ).toBe(false);
});

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

test("the steps' activity kinds are the stream's, so neither can grow alone", () => {
  const same: Same<StepActivityKind, BrowserActivity["kind"]> = true;

  expect(same).toBe(true);
});
