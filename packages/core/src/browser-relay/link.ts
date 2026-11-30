// Copied into the sandbox with wire.ts, so it imports only node: modules and ./wire.ts.
import { setTimeout as delay } from "node:timers/promises";
import {
  RELAY_CLOSE,
  RELAY_POLL_FALLBACK_MS,
  RELAY_REQUEST_TIMEOUT_MS,
  RELAY_SILENCE_MS,
  RelayWire,
  relayDownAnswer,
  relayServerMessage,
  relayUpAnswer,
  type RelayClientMessage,
  type RelayDown,
  type RelayDownAnswer,
  type RelayFrame,
  type RelayUp,
} from "./wire.ts";

/** What the link does after a refusal: end (the link throws) or try again in a second. */
export type RelayRefusal = "stop" | "retry";

/** The part of a WebSocket the link uses; browsers, Bun, Node and Electron's main all have it. */
export interface RelaySocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "message" | "close", listener: (event: Event) => void): void;
}

/** A message event's text, from any WebSocket implementation. */
const messageText = (event: Event) => ("data" in event ? String(event.data) : "");

/** A close event's code; 1006 (abnormal) when the implementation gives none. */
const closeCode = (event: Event) => ("code" in event ? Number(event.code) : 1006);

/** Opens a socket to the relay; null when this end only polls. */
export type RelaySocketOpener = ((signal: AbortSignal) => Promise<RelaySocket>) | null;

export interface RelayLinkOptions {
  /** The current wire. The sandbox starts a new one when the desktop reconnects. */
  wire(): RelayWire;
  receive(frame: RelayFrame): void;
  /** After an acknowledged uplink, so paused sockets can read again. */
  drained(): void;
  /** Every downlink answer, empty ones included. */
  answered(answer: RelayDownAnswer): void;
  /** One HTTP relay request, for the long-poll fallback. */
  post(path: "up" | "down", body: RelayUp | RelayDown, signal: AbortSignal): Promise<Response>;
  /** Opens a WebSocket to the relay; null polls only. */
  socket: RelaySocketOpener;
  /**
   * A refused request (an HTTP status) or socket (a close code), with the lease the agent named
   * when the desktop reconnected under a new one.
   */
  refused(status: number, lease: string | undefined): RelayRefusal;
  /** Nothing has reached the agent for `ms`: true ends the link. */
  unreachable(ms: number): boolean;
  signal: AbortSignal;
  now?: () => number;
}

/** A refusal raised while opening a socket, such as a ticket the API wouldn't issue. */
export class RelayRefused extends Error {
  constructor(readonly status: number) {
    super(`Browser relay refused (${status})`);
  }
}

/**
 * Carries the wire between this end and the agent until `signal` aborts: over a WebSocket when it
 * opens, else over HTTP long polling. After two sockets in a row fail to open it polls for
 * RELAY_POLL_FALLBACK_MS, then tries a socket again. Either way the wire's seq and ack make a
 * reconnect lose and repeat nothing. Throws when the end should stop (a refusal, or unreachable).
 */
export async function runRelayLink(options: RelayLinkOptions) {
  const now = options.now ?? Date.now;
  let lastSuccess = now();
  let failedSockets = 0;
  let pollUntil = options.socket ? 0 : Number.POSITIVE_INFINITY;

  const reached = () => {
    lastSuccess = now();
  };

  /** Applies a refusal and the unreachable rule, then waits; throws to end the link. */
  const settle = async (status: number | undefined, lease?: string, wait = 1000) => {
    if (status !== undefined && options.refused(status, lease) === "stop")
      throw new RelayRefused(status);

    if (options.unreachable(now() - lastSuccess))
      throw new Error("The browser relay can't reach the agent");
    await delay(wait, undefined, { signal: options.signal });
  };

  /* oxlint-disable no-await-in-loop -- one transport at a time, each after the last ends */
  while (!options.signal.aborted) {
    if (options.socket && now() >= pollUntil) {
      const started = now();
      const outcome = await socketSession(options, options.socket, reached);

      if (outcome.opened) failedSockets = 0;
      else failedSockets++;

      if (failedSockets >= 2) {
        pollUntil = now() + RELAY_POLL_FALLBACK_MS;
        failedSockets = 0;
      }

      // A connection that ran a while (and ended at its time limit) reconnects at once.
      if (outcome.refused === undefined && outcome.opened && now() - started > 10000) continue;
      // A socket that never opened tries again soon, so falling back to HTTP takes under a second.
      await settle(outcome.refused, outcome.lease, outcome.opened ? 1000 : 250);
      continue;
    }

    await pollSession(options, pollUntil, reached, settle);
  }
  /* oxlint-enable no-await-in-loop */
}

interface SocketOutcome {
  opened: boolean;
  /** A refusal: a close code from the agent, or the API's status for the ticket. */
  refused?: number;
  lease?: string;
}

/** One WebSocket, from open to close. The agent pushes batches; the end acks each one. */
async function socketSession(
  options: RelayLinkOptions,
  open: NonNullable<RelaySocketOpener>,
  reached: () => void,
): Promise<SocketOutcome> {
  const abort = new AbortController();
  const signal = AbortSignal.any([options.signal, abort.signal]);
  let socket: RelaySocket;

  try {
    socket = await open(signal);
  } catch (error) {
    return error instanceof RelayRefused
      ? { opened: false, refused: error.status }
      : { opened: false };
  }

  const wire = options.wire();
  let opened = false;
  let closed = false;
  let inFlight = false;
  let waiting = false;
  let lease: string | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  const { promise, resolve } = Promise.withResolvers<SocketOutcome>();

  const send = (message: RelayClientMessage) => {
    if (!closed) socket.send(JSON.stringify(message));
  };

  const listen = () => {
    clearTimeout(silence);
    silence = setTimeout(() => socket.close(RELAY_CLOSE.silent, "silent"), RELAY_SILENCE_MS);
  };

  // One batch in flight; the next goes when it's acknowledged, or when a frame is queued.
  const next = () => {
    if (closed || inFlight) return;

    const packet = wire.up();

    if (packet) {
      inFlight = true;
      send({ t: "up", ...packet });

      return;
    }

    if (!waiting) {
      waiting = true;
      void (async () => {
        await wire.sendable();
        waiting = false;
        next();
      })();
    }
  };

  const onAbort = () => socket.close(1000, "stopped");
  signal.addEventListener("abort", onAbort, { once: true });

  socket.addEventListener("open", () => {
    opened = true;
    listen();
    send({ t: "down", ...wire.down() });
    next();
  });

  socket.addEventListener("message", (event) => {
    listen();

    try {
      const message = relayServerMessage.parse(JSON.parse(messageText(event)));

      if (message.t === "down") {
        const { t: _down, ...answer } = message;
        wire.accept(answer, options.receive);
        reached();
        options.answered(answer);

        // The end started a new wire (a new lease): reconnect with it.
        if (options.wire() !== wire) socket.close(1000, "new wire");
        else if (answer.frames.length) send({ t: "down", ...wire.down() });
      } else if (message.t === "ack") {
        wire.acknowledge(message);
        reached();
        inFlight = false;
        options.drained();
        next();
      } else if (message.t === "congested") {
        inFlight = false;
        setTimeout(next, 250);
      } else {
        lease = message.lease;
        socket.close(1000, "lease");
      }
    } catch {
      socket.close(1002, "protocol");
    }
  });

  socket.addEventListener("close", (event) => {
    const code = closeCode(event);
    closed = true;
    clearTimeout(silence);
    signal.removeEventListener("abort", onAbort);
    abort.abort();

    const refused =
      lease !== undefined ? RELAY_CLOSE.conflict : code >= 4400 && code < 4500 ? code : undefined;

    resolve(refused === undefined ? { opened } : { opened, refused, lease });
  });

  return promise;
}

/** A refused response: the status, and the lease the agent named, if any. */
async function refusal(response: Response) {
  const named = relayDownAnswer
    .pick({ lease: true })
    .safeParse(await response.json().catch(() => null));

  return { status: response.status, lease: named.success ? named.data.lease : undefined };
}

/** HTTP long polling until `until`: a downlink loop and an uplink loop, as in ADR 0043. */
async function pollSession(
  options: RelayLinkOptions,
  until: number,
  reached: () => void,
  settle: (status: number | undefined, lease?: string) => Promise<void>,
) {
  const now = options.now ?? Date.now;
  const stop = new AbortController();
  const signal = AbortSignal.any([options.signal, stop.signal]);
  const remaining = until - now();

  const timer = Number.isFinite(remaining)
    ? setTimeout(() => stop.abort(), Math.max(0, remaining))
    : undefined;

  signal.addEventListener("abort", () => options.wire().close(), { once: true });

  const request = (path: "up" | "down", body: RelayUp | RelayDown) =>
    options.post(
      path,
      body,
      AbortSignal.any([signal, AbortSignal.timeout(RELAY_REQUEST_TIMEOUT_MS)]),
    );

  /* oxlint-disable no-await-in-loop -- each direction keeps its own order */
  const downlink = async () => {
    while (!signal.aborted) {
      const wire = options.wire();

      try {
        const response = await request("down", wire.down());

        if (!response.ok) {
          const { status, lease } = await refusal(response);
          await settle(status, lease);
          continue;
        }

        const answer = relayDownAnswer.parse(await response.json());

        if (wire !== options.wire()) continue;

        wire.accept(answer, options.receive);
        reached();
        options.answered(answer);
      } catch (error) {
        if (signal.aborted) return;

        if (error instanceof RelayRefused) throw error;
        await settle(undefined);
      }
    }
  };

  const uplink = async () => {
    while (!signal.aborted) {
      const wire = options.wire();
      await wire.sendable();
      const packet = wire.up();

      if (!packet || signal.aborted || wire !== options.wire()) continue;

      try {
        const response = await request("up", packet);

        if (response.status === 429) {
          await delay(250, undefined, { signal });
          continue;
        }

        if (!response.ok) {
          const { status, lease } = await refusal(response);
          await settle(status, lease);
          continue;
        }

        wire.acknowledge(relayUpAnswer.parse(await response.json()));
        reached();
        options.drained();
      } catch (error) {
        if (signal.aborted) return;

        if (error instanceof RelayRefused) throw error;
        await settle(undefined);
      }
    }
  };
  /* oxlint-enable no-await-in-loop */

  try {
    const loops = [downlink(), uplink()];

    // Either direction ending stops the other.
    for (const loop of loops) loop.catch(() => stop.abort());
    await Promise.all(loops);
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
