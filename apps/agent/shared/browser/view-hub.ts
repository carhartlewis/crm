import {
  decodeFrame,
  viewerMessage,
  viewerUpdate,
  workerMessage,
  workerUpdate,
  type BrowserCommand,
  type BrowserState,
  type CommandResult,
  type ViewerUpdate,
  type WorkerUpdate,
} from "@comp/core/browser-stream";
import {
  commandResultChannel,
  frameMessage,
  jsonMessage,
  readMessage,
  toViewers,
  toWorker,
  type BrowserBus,
} from "./bus.ts";

/** The part of a WebSocket peer the hub uses. */
export interface HubPeer {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

/** The session's stored state and command queue. */
export interface HubStore {
  readState(): Promise<BrowserState | null>;
  /** Stores the state the worker reported and returns what panes should see. */
  writeState(state: BrowserState): Promise<BrowserState>;
  nextCommand(): Promise<BrowserCommand | null>;
  completeCommand(result: CommandResult): Promise<void>;
}

/** A message for the worker or a pane, checked against its schema before it leaves. */
const sendJson = (peer: HubPeer, value: WorkerUpdate | ViewerUpdate) =>
  peer.send(JSON.stringify(value));

/** A frame a pane didn't acknowledge within this long is treated as lost. */
const ACK_TIMEOUT_MS = 2000;

/**
 * The worker's socket (ADR 0047). Frames, state, results and pointers it sends reach the panes
 * through the bus. Panes' input, acks and settings reach it, and so do queued commands, as soon
 * as they're queued.
 */
export function workerSocketServer(
  peer: HubPeer,
  options: { session: string; bus: BrowserBus; store: HubStore },
) {
  const { session, bus, store } = options;
  let closed = false;
  let stop: (() => void) | undefined;
  let draining: Promise<void> | undefined;
  let drainAgain = false;
  const isClosed = () => closed;

  // Serialized: a wake during a drain runs one more pass after it.
  const drain = (): Promise<void> => {
    if (draining) {
      drainAgain = true;

      return draining;
    }

    draining = (async () => {
      /* oxlint-disable no-await-in-loop -- commands leave the queue in order */
      do {
        drainAgain = false;

        for (;;) {
          const command = await store.nextCommand();

          if (!command || isClosed()) break;

          sendJson(peer, { t: "command", command });
        }
      } while (drainAgain && !isClosed());
      /* oxlint-enable no-await-in-loop */
    })().finally(() => {
      draining = undefined;
    });

    return draining;
  };

  async function start() {
    stop = await bus.subscribe(toWorker(session), (bytes) => {
      const received = readMessage(bytes);

      // A queued command's wake drains the queue; anything else must be a worker update.
      if (received?.kind === "wake") {
        void drain().catch(() => peer.close(1011, "relay error"));

        return;
      }

      if (received?.kind !== "json") return;

      const update = workerUpdate.safeParse(received.value);

      if (update.success && !closed) sendJson(peer, update.data);
    });

    if (closed) stop();
    else await drain();
  }

  async function message(data: string | Uint8Array) {
    if (closed) return;

    if (data instanceof Uint8Array) {
      // A frame: checked, then passed to the panes untouched.
      if (decodeFrame(data)) await bus.publish(toViewers(session), frameMessage(data));

      return;
    }

    const parsed = workerMessage.safeParse(parseJson(data));

    if (!parsed.success) return;

    const update = parsed.data;

    if (update.t === "state") {
      const state = await store.writeState(update.state);
      await bus.publish(toViewers(session), jsonMessage({ t: "state", state }));
    } else if (update.t === "result") {
      await store.completeCommand(update.result);
      await bus.publish(
        commandResultChannel(session, update.result.id),
        jsonMessage(update.result),
      );
    } else await bus.publish(toViewers(session), jsonMessage(update));
  }

  return {
    start,
    message,
    close() {
      closed = true;
      stop?.();
    },
  };
}

/**
 * A pane's socket. It gets the state at once, then frames one at a time: the next goes when the
 * pane acknowledges the last, and only the newest waits. Acks go back to the worker, so the
 * browser streams at the pace of the panes that paint.
 */
export function viewerSocketServer(
  peer: HubPeer,
  options: {
    session: string;
    bus: BrowserBus;
    store: Pick<HubStore, "readState">;
    now?: () => number;
  },
) {
  const { session, bus, store } = options;
  const now = options.now ?? Date.now;
  let closed = false;
  let stop: (() => void) | undefined;
  let inFlight: { seq: number; at: number } | null = null;
  let pending: Uint8Array | null = null;

  const sendFrame = (frame: Uint8Array) => {
    const decoded = decodeFrame(frame);

    if (!decoded) return;

    inFlight = { seq: decoded.header.seq, at: now() };
    peer.send(frame);
  };

  async function start() {
    stop = await bus.subscribe(toViewers(session), (bytes) => {
      if (closed) return;

      const received = readMessage(bytes);

      if (received?.kind === "json") {
        const update = viewerUpdate.safeParse(received.value);

        if (update.success) sendJson(peer, update.data);
      } else if (received?.kind === "frame") {
        // One frame in flight; a newer one replaces any that waits.
        if (inFlight && now() - inFlight.at < ACK_TIMEOUT_MS) pending = received.frame;
        else sendFrame(received.frame);
      }
    });

    if (closed) {
      stop();

      return;
    }

    const state = await store.readState();

    if (state) sendJson(peer, { t: "state", state });
    // The worker resends the current frame for this pane.
    await bus.publish(toWorker(session), jsonMessage({ t: "viewer" }));
  }

  async function message(data: string | Uint8Array) {
    if (closed || data instanceof Uint8Array) return;

    const parsed = viewerMessage.safeParse(parseJson(data));

    if (!parsed.success) return;

    const update = parsed.data;

    if (update.t === "ack") {
      if (inFlight && update.seq >= inFlight.seq) inFlight = null;

      const next = pending;
      pending = null;

      if (next) sendFrame(next);
    }

    // Input, acks, frame caps and still requests are the worker's to act on.
    await bus.publish(toWorker(session), jsonMessage(update));
  }

  return {
    start,
    message,
    close() {
      closed = true;
      stop?.();
    },
  };
}

function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
