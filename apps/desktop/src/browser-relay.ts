import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import {
  NATIVE_CDP_HOST,
  NATIVE_CDP_PORT,
  NATIVE_CONTROL_PORT,
  RELAY_CLOSE,
  RELAY_REQUEST_TIMEOUT_MS,
  RELAY_STALE_MS,
  RelayWire,
  relayTicket,
  type RelayDown,
  type RelayFrame,
  type RelayUp,
} from "@comp/core/browser-relay";
import { RelayRefused, runRelayLink, type RelaySocket } from "@comp/core/browser-relay/link";
import { RelaySockets, memoryStreams, type RelayStream } from "@comp/core/browser-relay/sockets";
import { resolveRelayTarget } from "@comp/core/browser-relay/target";

export function startBrowserRelay(
  endpoint: string,
  request: (url: string, init: RequestInit) => Promise<Response>,
  signal: AbortSignal,
  resolve = resolveRelayTarget,
  dial = connect,
  now = Date.now,
  /** Opens the relay WebSocket; null uses HTTP long polling only. */
  openSocket: ((url: string) => RelaySocket) | null = (url) => new WebSocket(url),
  /**
   * Takes a CDP stream from the sandbox to the chat's native browser (ADR 0049); null where the
   * chat's browser runs in the sandbox. Set, the desktop tells the agent it can show it natively.
   */
  native: ((stream: RelayStream, port: number) => void) | null = null,
) {
  const newWire = () => new RelayWire(randomBytes(16).toString("hex"), native !== null);
  let wire = newWire();

  const sockets = new RelaySockets(
    (frame) => wire.push(frame),
    () => wire.backlog,
  );

  const opening = new Set<string>();
  const cancelled = new Set<string>();

  async function open(frame: Extract<RelayFrame, { type: "open" }>) {
    if (opening.has(frame.id) || sockets.sockets.has(frame.id)) return;

    if (opening.size + sockets.sockets.size >= 32) {
      wire.push({ type: "close", id: frame.id });

      return;
    }

    // The native browser's CDP: an in-memory stream, never a name to resolve or a socket to dial.
    if (frame.host === NATIVE_CDP_HOST) {
      if (!native || (frame.port !== NATIVE_CDP_PORT && frame.port !== NATIVE_CONTROL_PORT)) {
        wire.push({ type: "close", id: frame.id });

        return;
      }

      const [mine, theirs] = memoryStreams();
      sockets.add(frame.id, theirs);
      native(mine, frame.port);
      wire.push({ type: "ready", id: frame.id });

      return;
    }

    opening.add(frame.id);

    try {
      const address = await resolve(frame.host);

      if (signal.aborted || cancelled.has(frame.id)) return;

      const socket = dial({
        host: address.address,
        family: address.family,
        port: frame.port,
        allowHalfOpen: true,
      });

      sockets.add(frame.id, socket);
      socket.once("connect", () => {
        try {
          wire.push({ type: "ready", id: frame.id });
        } catch {
          sockets.close();
        }
      });
    } catch {
      try {
        wire.push({ type: "close", id: frame.id });
      } catch {
        sockets.close();
      }
    } finally {
      opening.delete(frame.id);
      cancelled.delete(frame.id);
    }
  }

  function receive(frame: RelayFrame) {
    if (frame.type === "open") void open(frame).catch(() => sockets.close());
    else {
      if (frame.type === "close" && opening.has(frame.id)) cancelled.add(frame.id);
      sockets.receive(frame);
    }
  }

  let browserSeenAt: number | undefined;
  const { promise: ready, resolve: connected, reject: failed } = Promise.withResolvers<void>();
  const deniedCodes = new Set([401, 403, 404, RELAY_CLOSE.unauthorized, RELAY_CLOSE.gone]);

  const post = (path: "up" | "down", body: RelayUp | RelayDown, abort: AbortSignal) =>
    request(`${endpoint}/${path}`, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: abort,
    });

  // A single-use ticket through the authenticated API, then the socket (ADR 0045).
  const socket = openSocket
    ? async (abort: AbortSignal) => {
        const response = await request(`${endpoint}/ticket`, {
          method: "POST",
          credentials: "include",
          redirect: "error",
          signal: AbortSignal.any([abort, AbortSignal.timeout(RELAY_REQUEST_TIMEOUT_MS)]),
        });

        if (!response.ok) throw new RelayRefused(response.status);

        const { ticket } = relayTicket.parse(await response.json());
        const url = new URL(`${endpoint}/ws`);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("ticket", ticket);

        return openSocket(url.href);
      }
    : null;

  const done = (async () => {
    try {
      await runRelayLink({
        wire: () => wire,
        receive,
        drained: () => sockets.drain(),
        answered: (answer) => {
          if (answer.browser) browserSeenAt = now();

          // The sandbox started again: its old streams are gone, and a new lease starts clean.
          if (answer.rotate && answer.lease === wire.lease) {
            sockets.close();
            wire.close();
            wire = newWire();
          }

          connected();
        },
        post,
        socket,
        // Signed out, the chat deleted, or no longer its starter: stop.
        refused: (status) => (deniedCodes.has(status) ? "stop" : "retry"),
        unreachable: (ms) => ms > RELAY_STALE_MS,
        signal,
        now,
      });
    } finally {
      sockets.close();
      wire.close();
    }
  })();

  done.catch(failed);
  // Callers read `ready` when they need it; a relay that stops first isn't an unhandled error.
  ready.catch(() => undefined);

  return {
    ready,
    done,
    idle: () => sockets.sockets.size === 0 && opening.size === 0,
    /** When the agent last said the session's browser was running. */
    browserSeenAt: () => browserSeenAt,
  };
}

/** How long a relay outlives the last chat view that wanted it, as T3 Code's idle agent tabs. */
export const RELAY_UNWANTED_MS = 30 * 60_000;

/** How long a relay outlives the session's browser. */
export const RELAY_BROWSER_GONE_MS = 60_000;

/**
 * A relay ends once nothing uses it: no chat view has wanted it for RELAY_UNWANTED_MS, it has no
 * open connections, and the session's browser has been gone for RELAY_BROWSER_GONE_MS. A
 * background turn keeps its relay while its browser runs.
 */
export function relayUnused(relay: {
  now: number;
  wantedAt: number;
  idle: boolean;
  browserSeenAt: number | undefined;
}) {
  return (
    relay.idle &&
    relay.now - relay.wantedAt > RELAY_UNWANTED_MS &&
    (relay.browserSeenAt === undefined || relay.now - relay.browserSeenAt > RELAY_BROWSER_GONE_MS)
  );
}
