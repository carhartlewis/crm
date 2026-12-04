import { z } from "zod";

/*
 * The Browser pane's stream (ADR 0047): frames, state and input between the sandbox worker, the
 * agent and the pane, over WebSockets. Frames are binary, everything else JSON. This file is
 * copied into the sandbox as `browser/stream.ts`, so it imports nothing but zod.
 */

/** The pane's frame cap; agent-browser's stream allows 1–120. */
export const STREAM_MAX_FPS = 30;

/** How long the agent's cursor shows the target before the action runs. */
export const AGENT_CURSOR_LEAD_MS = 160;

/** How long a click's ripple shows before the action runs. */
export const AGENT_CURSOR_CLICK_MS = 40;

/** A page settles after this long without frames or input; a sharp still then replaces it. */
export const STREAM_SETTLE_MS = 200;

const tab = z.object({
  id: z.string().max(200),
  title: z.string().max(1024),
  url: z.string().max(8192),
  active: z.boolean(),
  agent: z.boolean().default(false),
});

/** Where the agent is about to act, in the page's CSS pixels, on the agent's tab. */
export const browserPointer = z.object({
  phase: z.enum(["move", "click"]),
  x: z.number().min(-10000).max(100000),
  y: z.number().min(-10000).max(100000),
  sequence: z.number().int().nonnegative(),
  tab: z.string().max(200),
});

export type BrowserPointer = z.infer<typeof browserPointer>;

/** Everything about the browser but its pixels. */
export const browserState = z.object({
  connected: z.boolean(),
  /**
   * `native`: the desktop app shows the browser in its own webview, and the agent drives it over
   * CDP (ADR 0049). `sandbox`: the browser runs in the sandbox and streams frames (ADR 0047).
   */
  mode: z.enum(["sandbox", "native"]).default("sandbox"),
  network: z.enum(["device", "cloud"]).default("cloud"),
  networkConnected: z.boolean().default(true),
  /**
   * The agent waits for the person to sign in on its tab: the sign-in page it is on,
   * and since when. Null when it doesn't wait.
   */
  signin: z
    .object({ url: z.string().max(8192), since: z.number() })
    .nullable()
    .default(null),
  /** Cookies were imported since this browser started, so the pane stops offering it. */
  cookiesImported: z.boolean().default(false),
  url: z.string().max(8192),
  title: z.string().max(1024),
  /** CSS pixel size of the page; input is sent in these units. */
  viewport: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
  /** `active` is the tab this viewer shows; `agent` is the tab the agent works in. */
  tabs: z.array(tab).max(100),
  updatedAt: z.number(),
  /** The worker's code version: a browser started by older code is restarted (ADR 0052). */
  worker: z.string().max(64).optional(),
});

export type BrowserState = z.infer<typeof browserState>;

/** What one frame is: its seq (acked back), its tab, its CSS size and when it was captured. */
export const frameHeader = z.object({
  seq: z.number().int().nonnegative(),
  tab: z.string().max(200),
  width: z.number().positive(),
  height: z.number().positive(),
  at: z.number(),
  /** A screenshot at device scale that replaces the streamed frame of a settled page. */
  still: z.boolean().optional(),
});

export type FrameHeader = z.infer<typeof frameHeader>;

/** A frame on the wire: a 4-byte header length, the header as JSON, then the JPEG. */
export function encodeFrame(header: FrameHeader, jpeg: Uint8Array) {
  const head = new TextEncoder().encode(JSON.stringify(header));
  const bytes = new Uint8Array(4 + head.length + jpeg.length);
  new DataView(bytes.buffer).setUint32(0, head.length);
  bytes.set(head, 4);
  bytes.set(jpeg, 4 + head.length);

  return bytes;
}

/** The frame in `bytes`, or null for anything else. */
export function decodeFrame(bytes: Uint8Array) {
  if (bytes.length < 4) return null;

  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);

  if (length > 4096 || bytes.length < 4 + length) return null;

  try {
    const header = frameHeader.safeParse(
      JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))),
    );

    return header.success ? { header: header.data, jpeg: bytes.subarray(4 + length) } : null;
  } catch {
    return null;
  }
}

const point = { x: z.number().min(0).max(8192), y: z.number().min(0).max(8192) };

/** The person's input in the pane, in page CSS pixels. */
export const viewerInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mouse"),
    event: z.enum(["pressed", "released", "moved"]),
    ...point,
    button: z.enum(["none", "left", "middle", "right"]).default("none"),
    clickCount: z.number().int().min(0).max(3).default(0),
    modifiers: z.number().int().min(0).max(15).default(0),
  }),
  z.object({
    type: z.literal("wheel"),
    ...point,
    deltaX: z.number().min(-10000).max(10000),
    deltaY: z.number().min(-10000).max(10000),
  }),
  z.object({
    type: z.literal("key"),
    event: z.enum(["down", "up"]),
    key: z.string().min(1).max(40),
    code: z.string().max(40).optional(),
    /** The character a key types, such as "\r" for Enter. */
    text: z.string().max(4).optional(),
    modifiers: z.number().int().min(0).max(15).default(0),
  }),
  /** Typed or pasted text, inserted as one input. */
  z.object({ type: z.literal("text"), text: z.string().min(1).max(10000) }),
]);

export type ViewerInput = z.infer<typeof viewerInput>;

/** What the pane sends on its socket. */
export const viewerMessage = z.discriminatedUnion("t", [
  /** The frame it painted, so the next can come. */
  z.object({ t: z.literal("ack"), seq: z.number().int().nonnegative() }),
  z.object({ t: z.literal("input"), input: viewerInput }),
  /** 0 pauses frames while the pane is hidden. */
  z.object({ t: z.literal("config"), maxFps: z.number().int().min(0).max(STREAM_MAX_FPS) }),
  /** The page settled: replace the streamed frame with a sharp still. */
  z.object({ t: z.literal("still") }),
  /** A native pane is showing the browser, so the agent's cursor plays (ADR 0049). */
  z.object({ t: z.literal("watching") }),
]);

export type ViewerMessage = z.infer<typeof viewerMessage>;

/** What the agent sends the pane, besides binary frames. */
export const viewerUpdate = z.discriminatedUnion("t", [
  z.object({ t: z.literal("state"), state: browserState }),
  z.object({ t: z.literal("pointer"), pointer: browserPointer }),
]);

export type ViewerUpdate = z.infer<typeof viewerUpdate>;

/** A command for the worker: the pane's (tabs, navigation, cookies) or the agent's. */
export const browserCommand = z.object({
  id: z.string(),
  expiresAt: z.number(),
  args: z.array(z.string()),
  /** The agent's steps, run in order until one fails (ADR 0052); `args` is the first. */
  steps: z.array(z.array(z.string()).max(21)).min(1).max(10).optional(),
  cookies: z.array(z.record(z.string(), z.json())).optional(),
  source: z.enum(["user", "agent"]),
});

export type BrowserCommand = z.infer<typeof browserCommand>;

export const commandResult = z.object({
  id: z.string(),
  ok: z.boolean(),
  output: z.string().max(100000),
});

export type CommandResult = z.infer<typeof commandResult>;

/** What the worker sends the agent, besides binary frames. */
export const workerMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("state"), state: browserState }),
  z.object({ t: z.literal("result"), result: commandResult }),
  z.object({ t: z.literal("pointer"), pointer: browserPointer }),
]);

export type WorkerMessage = z.infer<typeof workerMessage>;

/** What the agent sends the worker. */
export const workerUpdate = z.discriminatedUnion("t", [
  z.object({ t: z.literal("command"), command: browserCommand }),
  z.object({ t: z.literal("input"), input: viewerInput }),
  z.object({ t: z.literal("ack"), seq: z.number().int().nonnegative() }),
  z.object({ t: z.literal("config"), maxFps: z.number().int().min(0).max(STREAM_MAX_FPS) }),
  z.object({ t: z.literal("still") }),
  /** A pane started watching: resend the current frame. */
  z.object({ t: z.literal("viewer") }),
  z.object({ t: z.literal("watching") }),
]);

export type WorkerUpdate = z.infer<typeof workerUpdate>;

/** A key as agent-browser's stream takes it. */
interface StreamKey {
  type: "input_keyboard";
  eventType: "keyDown" | "rawKeyDown" | "keyUp";
  key: string;
  modifiers: number;
  code?: string;
  text?: string;
}

/**
 * The inputs agent-browser's stream takes for a pane input. Text goes one character per input:
 * Chromium inserts nothing for a `char` event with several characters.
 */
export function streamInputs(input: ViewerInput) {
  return input.type === "text"
    ? Array.from(input.text, (text) => ({ type: "input_keyboard", eventType: "char", text }))
    : [streamInput(input)];
}

function streamInput(input: Exclude<ViewerInput, { type: "text" }>) {
  switch (input.type) {
    case "mouse":
      return {
        type: "input_mouse",
        eventType:
          input.event === "pressed"
            ? "mousePressed"
            : input.event === "released"
              ? "mouseReleased"
              : "mouseMoved",
        x: input.x,
        y: input.y,
        button: input.button,
        clickCount: input.clickCount,
        modifiers: input.modifiers,
      };
    case "wheel":
      return {
        type: "input_mouse",
        eventType: "mouseWheel",
        x: input.x,
        y: input.y,
        deltaX: input.deltaX,
        deltaY: input.deltaY,
      };
    case "key": {
      const key: StreamKey = {
        type: "input_keyboard",
        eventType: input.event === "down" ? (input.text ? "keyDown" : "rawKeyDown") : "keyUp",
        key: input.key,
        modifiers: input.modifiers,
      };

      if (input.code) key.code = input.code;

      if (input.text && input.event === "down") key.text = input.text;

      return key;
    }

    default:
      return input satisfies never;
  }
}

/** Pointer moves and wheel deltas waiting for the next animation frame, merged. */
export function coalesceInput(waiting: ViewerInput[], next: ViewerInput): ViewerInput[] {
  const last = waiting.at(-1);

  if (
    next.type === "mouse" &&
    next.event === "moved" &&
    last?.type === "mouse" &&
    last.event === "moved"
  )
    return [...waiting.slice(0, -1), next];

  // Same direction only: a reversal at an edge stays separate.
  if (
    next.type === "wheel" &&
    last?.type === "wheel" &&
    Math.sign(last.deltaY) === Math.sign(next.deltaY) &&
    Math.sign(last.deltaX) === Math.sign(next.deltaX)
  )
    return [
      ...waiting.slice(0, -1),
      { ...next, deltaX: last.deltaX + next.deltaX, deltaY: last.deltaY + next.deltaY },
    ];

  return [...waiting, next];
}

/** What a pointer action aims at: an element (a ref or selector) or a point. */
export type PointerTarget =
  | { kind: "element"; target: string; phase: BrowserPointer["phase"] }
  | { kind: "point"; x: number; y: number; phase: BrowserPointer["phase"] };

const clicks = new Set(["click", "dblclick", "check", "uncheck"]);
const moves = new Set(["hover", "focus", "fill", "type", "select", "scrollintoview"]);

/**
 * Where the agent's cursor goes before an agent-browser command, in order, or nothing for a
 * command that doesn't point (navigation, reading, keys).
 */
export function pointerTargets(args: readonly string[]): PointerTarget[] {
  const [action, first, second] = args;

  if (!action || !first || first.startsWith("-")) return [];

  if (clicks.has(action)) return [{ kind: "element", target: first, phase: "click" }];

  if (moves.has(action)) return [{ kind: "element", target: first, phase: "move" }];

  if (action === "drag" && second)
    return [
      { kind: "element", target: first, phase: "move" },
      { kind: "element", target: second, phase: "move" },
    ];

  if (action === "mouse" && first === "move") {
    const x = Number(args[2]);
    const y = Number(args[3]);

    return Number.isFinite(x) && Number.isFinite(y) ? [{ kind: "point", x, y, phase: "move" }] : [];
  }

  return [];
}

/** The centre of an element's box from `agent-browser get box`, in viewport CSS pixels. */
export function boxCentre(output: string) {
  try {
    const box = z
      .object({
        data: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
      })
      .parse(JSON.parse(output));

    return { x: box.data.x + box.data.width / 2, y: box.data.y + box.data.height / 2 };
  } catch {
    return null;
  }
}
