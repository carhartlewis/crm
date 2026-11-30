import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { RelayWire, relayPacket, type RelayFrame } from "@crm/core/browser-relay";
import { RelaySockets } from "@crm/core/browser-relay/sockets";
import { resolveRelayTarget } from "@crm/core/browser-relay/target";

export function startBrowserRelay(
  endpoint: string,
  request: (url: string, init: RequestInit) => Promise<Response>,
  signal: AbortSignal,
  resolve = resolveRelayTarget,
  dial = connect,
) {
  const wire = new RelayWire(randomBytes(16).toString("hex"));
  const sockets = new RelaySockets((frame) => wire.push(frame));
  const opening = new Set<string>();
  const cancelled = new Set<string>();

  async function open(frame: Extract<RelayFrame, { type: "open" }>) {
    if (opening.has(frame.id) || sockets.sockets.has(frame.id)) return;

    if (opening.size + sockets.sockets.size >= 32) {
      wire.push({ type: "close", id: frame.id });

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

  let denied = false;

  async function exchange() {
    const response = await request(endpoint, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(wire.packet()),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });

    denied = [401, 403, 404].includes(response.status);

    if (!response.ok) throw new Error(`Browser relay unavailable (${response.status})`);
    wire.accept(relayPacket.parse(await response.json()), receive);
  }

  const ready = exchange();

  const done = (async () => {
    try {
      await ready;
      let lastSuccess = Date.now();

      // Ordered exchanges are required for TCP acknowledgement and retransmission.
      /* oxlint-disable no-await-in-loop */
      while (!signal.aborted) {
        await delay(sockets.sockets.size || opening.size ? 100 : 1000, undefined, { signal });

        try {
          await exchange();
          lastSuccess = Date.now();
        } catch (error) {
          if (denied || signal.aborted || Date.now() - lastSuccess > 15000) throw error;
          await delay(1000, undefined, { signal });
        }
      }
      /* oxlint-enable no-await-in-loop */
    } finally {
      sockets.close();
    }
  })();

  return { ready, done, idle: () => sockets.sockets.size === 0 && opening.size === 0 };
}
