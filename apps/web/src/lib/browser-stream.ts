import { relayTicket } from "@comp/core/browser-relay";
import {
  STREAM_MAX_FPS,
  STREAM_SETTLE_MS,
  coalesceInput,
  decodeFrame,
  viewerUpdate,
  type BrowserPointer,
  type BrowserState,
  type ViewerInput,
  type ViewerMessage,
} from "@comp/core/browser-stream";
import type { FramePainter } from "./browser-painter.ts";

/** The part of a WebSocket the stream uses. */
export interface StreamSocket {
  binaryType: BinaryType;
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "message" | "close", listener: (event: Event) => void): void;
}

export interface BrowserStreamOptions {
  /** A single-use ticket for the view socket, from the API (ADR 0045's pattern). */
  ticket(base: string): Promise<string>;
  open(url: string): StreamSocket;
  /** Runs `flush` before the next paint. */
  schedule(flush: () => void): void;
  setTimer(run: () => void, ms: number): ReturnType<typeof setTimeout>;
}

const defaultOptions: BrowserStreamOptions = {
  async ticket(base) {
    const response = await fetch(`${base}/view/ticket`, {
      method: "POST",
      credentials: "same-origin",
    });

    if (!response.ok) throw new StreamRefused(response.status);

    return relayTicket.parse(await response.json()).ticket;
  },
  open: (url) => new WebSocket(url),
  schedule: (flush) => requestAnimationFrame(flush),
  setTimer: (run, ms) => setTimeout(run, ms),
};

/** The API refused the socket: signed out, or the chat or its browser is gone. */
export class StreamRefused extends Error {
  constructor(readonly status: number) {
    super(`The browser stream was refused (${status})`);
  }
}

const emit = (listeners: Set<() => void>) => {
  for (const listener of listeners) listener();
};

/** Close codes that end the stream rather than reconnect (RELAY_CLOSE). */
const FINAL_CODES = new Set([4401, 4404]);

/**
 * The pane's view of one chat browser (ADR 0047): state for React, frames for a painter, and the
 * person's input. One socket, through the API with a ticket. Frames go to the painter, never to
 * React, and each is acked once painted so the next can come. The last frame of every tab is
 * kept, so switching tabs paints at once.
 */
export function createBrowserStream(base: string, options: BrowserStreamOptions = defaultOptions) {
  let state: BrowserState | null = null;
  let pointer: BrowserPointer | null = null;
  /** The tab picked in the pane before the browser confirms it. */
  let shownTab: string | undefined;
  const lastFrames = new Map<string, Uint8Array>();
  const stateListeners = new Set<() => void>();
  const pointerListeners = new Set<() => void>();
  let painter: FramePainter | null = null;
  let socket: StreamSocket | null = null;
  let stopped = false;
  /**
   * Which connection is current. `close` ends it, and a later subscribe starts a new one (React
   * StrictMode subscribes, unsubscribes and subscribes again on mount), so an old connection's
   * ticket or close event never acts for the new one.
   */
  let generation = 0;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let waiting: ViewerInput[] = [];
  let flushing = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let maxFps = STREAM_MAX_FPS;

  function send(message: ViewerMessage) {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message));
  }

  /** The tab the pane shows: the one picked, until the browser agrees, else the active one. */
  function visibleTab() {
    return shownTab ?? state?.tabs.find((tab) => tab.active)?.id;
  }

  function receiveFrame(bytes: Uint8Array) {
    const frame = decodeFrame(bytes);

    if (!frame) return;

    const ack = () => send({ t: "ack", seq: frame.header.seq });

    lastFrames.set(frame.header.tab, frame.jpeg);

    // A frame of another tab (the pane just switched) is kept for later, not drawn.
    if (painter && frame.header.tab === visibleTab()) painter.paint(frame.jpeg, ack);
    else ack();
  }

  function receiveText(text: string) {
    let update;

    try {
      update = viewerUpdate.safeParse(JSON.parse(text));
    } catch {
      return;
    }

    if (!update.success) return;

    if (update.data.t === "pointer") {
      pointer = update.data.pointer;
      emit(pointerListeners);

      return;
    }

    const next = update.data.state;
    const active = next.tabs.find((tab) => tab.active)?.id;

    // The browser caught up with the pane's pick.
    if (shownTab && active === shownTab) shownTab = undefined;

    for (const tab of lastFrames.keys())
      if (!next.tabs.some((each) => each.id === tab)) lastFrames.delete(tab);

    state = next;
    emit(stateListeners);
  }

  async function connect() {
    retry = undefined;

    const mine = generation;

    try {
      const ticket = await options.ticket(base);

      if (stopped || mine !== generation) return;

      const url = new URL(`${base}/view/ws`, globalThis.location?.href ?? "http://localhost");
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("ticket", ticket);

      const opened = options.open(url.href);
      opened.binaryType = "arraybuffer";
      socket = opened;

      opened.addEventListener("open", () => {
        failures = 0;

        if (maxFps !== STREAM_MAX_FPS) send({ t: "config", maxFps });
      });
      // Frames are binary; state and pointers are JSON text.
      opened.addEventListener("message", (event) => {
        const data = "data" in event ? event.data : null;

        if (data instanceof ArrayBuffer) receiveFrame(new Uint8Array(data));
        else if (data !== null) receiveText(String(data));
      });
      opened.addEventListener("close", (event) => {
        if (socket === opened) socket = null;

        if (mine !== generation) return;

        const code = "code" in event ? Number(event.code) : 1006;

        if (FINAL_CODES.has(code)) {
          end();

          return;
        }

        reconnect();
      });
    } catch (error) {
      if (mine !== generation) return;

      if (error instanceof StreamRefused && [401, 403, 404].includes(error.status)) end();
      else reconnect();
    }
  }

  /** Signed out, or the browser is gone: the pane shows its empty state. */
  function end() {
    stopped = true;
    state = null;
    emit(stateListeners);
  }

  function reconnect() {
    if (stopped || retry) return;

    failures++;
    // Renewals (every minute) reconnect at once; failures back off.
    retry = options.setTimer(
      () => void connect(),
      failures > 1 ? Math.min(3000, failures * 500) : 0,
    );
  }

  function flush() {
    flushing = false;

    for (const input of waiting) send({ t: "input", input });
    waiting = [];
  }

  const stream = {
    snapshot: () => state,
    subscribe(listener: () => void) {
      stateListeners.add(listener);

      // The first listener after a close starts a new connection.
      if (stateListeners.size === 1 && stopped) stopped = false;

      if (!socket && !retry && !stopped) void connect();

      return () => {
        stateListeners.delete(listener);

        if (!stateListeners.size) stream.close();
      };
    },
    pointerSnapshot: () => pointer,
    subscribePointer(listener: () => void) {
      pointerListeners.add(listener);

      return () => pointerListeners.delete(listener);
    },
    /** The tab the pane shows, the pick included. */
    visibleTab,
    /** Shows a tab at once from its last frame, before the browser switches to it. */
    showTab(tab: string) {
      shownTab = tab;
      const frame = lastFrames.get(tab);

      if (frame) painter?.paint(frame);

      emit(stateListeners);
    },
    /** The pick failed: show the browser's tab again. */
    revertTab() {
      shownTab = undefined;
      const tab = visibleTab();
      const frame = tab ? lastFrames.get(tab) : undefined;

      if (frame) painter?.paint(frame);

      emit(stateListeners);
    },
    /** Frames go to this painter until the returned function is called. */
    attach(next: FramePainter) {
      painter = next;
      const tab = visibleTab();
      const frame = tab ? lastFrames.get(tab) : undefined;

      if (frame) next.paint(frame);

      return () => {
        if (painter === next) painter = null;
      };
    },
    /**
     * The person's input. Pointer moves and wheel deltas wait for the next frame and merge; a
     * press, release, key or text sends what waits first, then itself.
     */
    input(input: ViewerInput) {
      const merges = (input.type === "mouse" && input.event === "moved") || input.type === "wheel";

      waiting = coalesceInput(waiting, input);

      if (!merges) {
        flush();

        return;
      }

      if (!flushing) {
        flushing = true;
        options.schedule(flush);
      }

      // After scrolling stops, a sharp still replaces the streamed frame.
      if (input.type === "wheel") {
        clearTimeout(settle);
        settle = options.setTimer(() => send({ t: "still" }), STREAM_SETTLE_MS);
      }
    },
    /** A native pane shows the browser itself: the agent's cursor plays while it says so. */
    watching() {
      send({ t: "watching" });
    },
    /** 0 while the pane is hidden, so the browser sends no frames. */
    setMaxFps(next: number) {
      if (next === maxFps) return;

      maxFps = next;
      send({ t: "config", maxFps });
    },
    close() {
      stopped = true;
      generation++;
      clearTimeout(retry);
      retry = undefined;
      clearTimeout(settle);
      socket?.close(1000, "closed");
      socket = null;
      lastFrames.clear();
    },
  };

  return stream;
}

export type BrowserStream = ReturnType<typeof createBrowserStream>;

/** One frame for a chat card, then the socket closes; null if none comes in 3 s. */
export function readBrowserFrame(
  base: string,
  signal: AbortSignal,
  options: BrowserStreamOptions = defaultOptions,
) {
  return new Promise<{ jpeg: Uint8Array; title: string } | null>((resolve) => {
    const stream = createBrowserStream(base, options);
    let title = "";

    const painter: FramePainter = {
      paint(jpeg) {
        finish({ jpeg: jpeg.slice(), title });
      },
      stop() {},
    };

    const unsubscribe = stream.subscribe(() => {
      title = stream.snapshot()?.title ?? title;
    });

    const detach = stream.attach(painter);
    const timeout = setTimeout(() => finish(null), 3000);

    function finish(frame: { jpeg: Uint8Array; title: string } | null) {
      clearTimeout(timeout);
      detach();
      unsubscribe();
      stream.close();
      resolve(frame);
    }

    signal.addEventListener("abort", () => finish(null), { once: true });
  });
}

/** A point on the drawn page, in the page's CSS pixels; null before the page has a size. */
export function pagePoint(
  client: { x: number; y: number },
  rect: { left: number; top: number; width: number; height: number },
  size: { width: number; height: number },
) {
  if (rect.width <= 0 || rect.height <= 0) return null;

  return {
    x: Math.min(size.width, Math.max(0, ((client.x - rect.left) * size.width) / rect.width)),
    y: Math.min(size.height, Math.max(0, ((client.y - rect.top) * size.height) / rect.height)),
  };
}
