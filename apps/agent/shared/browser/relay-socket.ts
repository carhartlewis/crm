import {
  RELAY_CLOSE,
  RELAY_KEEPALIVE_MS,
  RelayCongested,
  relayClientMessage,
  type RelayServerMessage,
} from "@comp/core/browser-relay";
import { wakeChannel, type RelaySide, type RelayStore } from "./relay.ts";

/** The part of a WebSocket peer the relay uses. */
export interface RelayPeer {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** Whether a side may use a lease: go on, or close with a code (and the desktop's lease). */
export type RelayAdmission = { ok: true } | { ok: false; code: number; lease?: string };

export interface RelaySocketOptions {
  store: RelayStore;
  session: string;
  side: RelaySide;
  /**
   * Checks the side's claim on a lease: on the first message (with `hello` for a new wire, which
   * may take over another desktop's lease) and then every check interval. The desktop's check
   * also keeps its lease fresh.
   */
  admit(claim: {
    lease: string;
    hello?: true | undefined;
    native?: true | undefined;
  }): Promise<RelayAdmission>;
  /**
   * Fields added to each keepalive: whether the session's browser runs, or that the desktop
   * should move to a new lease. A rotation is sent at the next lease check, not the next keepalive.
   */
  extras?(lease: string): Promise<{ browser?: boolean; rotate?: boolean }>;
  keepaliveMs?: number;
  checkMs?: number;
}

const opposite = (side: RelaySide): RelaySide => (side === "desktop" ? "sandbox" : "desktop");

/**
 * One relay WebSocket on the agent. Batches the end sends are stored as over HTTP. The other
 * side's batches are pushed as soon as they're stored (the Redis wake), one at a time: the next
 * goes when the end acknowledges it. Nothing leaves Redis before it's acknowledged, so a dropped
 * socket loses nothing: the end reconnects, wherever it lands, and acks from where it was.
 */
export function relaySocketServer(peer: RelayPeer, options: RelaySocketOptions) {
  const { store, session, side } = options;
  let lease: string | undefined;
  let acked = 0;
  let pushed = 0;
  let closed = false;
  let pumping: Promise<void> | undefined;
  let again = false;
  let stopWake: (() => void) | undefined;
  const timers: ReturnType<typeof setInterval>[] = [];

  const send = (message: RelayServerMessage) => {
    if (!closed) peer.send(JSON.stringify(message));
  };

  const close = (code: number, reason: string) => {
    if (closed) return;
    stop();
    peer.close(code, reason);
  };

  // Also the safety net: it keeps the lease's Redis state alive and pushes anything a lost wake
  // left behind.
  const keepalive = async () => {
    if (!lease) return;

    await store.keep(session, lease);
    void pump().catch(fail);
    send({ t: "down", lease, seq: acked, frames: [], ...(await options.extras?.(lease)) });
  };

  const check = async (current: string) => {
    if (!(await admit({ lease: current, native }))) return;

    if ((await options.extras?.(current))?.rotate) await keepalive();
  };

  // Serialized: a wake during a push runs one more pass after it.
  const pump = (): Promise<void> => {
    if (pumping) {
      again = true;

      return pumping;
    }

    pumping = (async () => {
      /* oxlint-disable no-await-in-loop -- each pass reads what the last one left */
      do {
        again = false;

        if (closed || !lease || pushed > acked) break;

        const answer = await store.down(session, side, { lease, ack: acked });

        if (answer.frames.length && answer.seq > acked) {
          pushed = answer.seq;
          send({ t: "down", ...answer });
        }
      } while (again);
      /* oxlint-enable no-await-in-loop */
    })().finally(() => {
      pumping = undefined;
    });

    return pumping;
  };

  const fail = () => close(1011, "relay error");
  const wake = () => void pump().catch(fail);

  async function admit(claim: {
    lease: string;
    hello?: true | undefined;
    native?: true | undefined;
  }) {
    const admission = await options.admit(claim);

    if (admission.ok) return true;

    if (admission.lease) send({ t: "lease", lease: admission.lease });
    close(admission.code, "refused");

    return false;
  }

  let native: true | undefined;

  async function start(claim: {
    lease: string;
    hello?: true | undefined;
    native?: true | undefined;
  }) {
    if (!(await admit(claim))) return false;

    native = claim.native;

    lease = claim.lease;
    const current = lease;
    stopWake = await store.subscribe(wakeChannel(session, current, opposite(side)), wake);

    if (closed) {
      stopWake();

      return false;
    }

    timers.push(
      setInterval(() => void keepalive().catch(fail), options.keepaliveMs ?? RELAY_KEEPALIVE_MS),
      setInterval(() => void check(current).catch(fail), options.checkMs ?? 5000),
    );
    // The first answer: the end knows it's connected, and the desktop whether a browser runs.
    await keepalive();

    return true;
  }

  function stop() {
    closed = true;

    for (const timer of timers) clearInterval(timer);

    stopWake?.();
  }

  async function handle(text: string) {
    if (closed) return;

    const parsed = relayClientMessage.safeParse(parseJson(text));

    if (!parsed.success) {
      close(1002, "protocol");

      return;
    }

    const packet = parsed.data;

    if (lease === undefined) {
      if (!(await start(packet))) return;
    } else if (packet.lease !== lease) {
      close(RELAY_CLOSE.conflict, "lease");

      return;
    }

    if (packet.t === "up") {
      try {
        send({ t: "ack", ...(await store.up(session, side, packet)) });
      } catch (error) {
        if (!(error instanceof RelayCongested)) throw error;
        send({ t: "congested", seq: packet.seq });
      }

      return;
    }

    acked = Math.max(acked, packet.ack);
    await pump();
  }

  let queue = Promise.resolve();

  /** Handles one message from the end. Messages run in order. */
  const message = (text: string) => {
    queue = queue.then(() => handle(text));

    return queue.catch(fail);
  };

  return { message, close: stop };
}

/** A frame's JSON, or null for one that isn't JSON (which then fails the schema). */
function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
