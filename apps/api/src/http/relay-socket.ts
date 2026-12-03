import { RELAY_CLOSE } from "@comp/core/browser-relay";
import { Effect } from "effect";
import { Socket } from "effect/socket";
import type { AgentSocket } from "../services/chat-agent.ts";

/**
 * How long one desktop relay socket lasts before the desktop gets a new ticket and connects
 * again (ADR 0045). The ticket runs the full chat check, so access is checked at least this often.
 */
export const RELAY_SOCKET_LIFETIME_MS = 60_000;

/** A close code the client may receive: application codes and a normal close pass through. */
const clientCode = (code: number) => (code === 1000 || (code >= 3000 && code < 5000) ? code : 1011);

/**
 * Carries frames both ways between the desktop's (or pane's) socket and the agent's until either closes or
 * the lifetime runs out, then closes both with the reason. Frames the desktop sends before the
 * agent's socket opens wait for it.
 */
export const pipeRelaySocket = (
  socket: Socket.Socket,
  upstream: AgentSocket,
  lifetimeMs = RELAY_SOCKET_LIFETIME_MS,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const writer = yield* socket.writer;
      const pull = yield* Socket.readerString(socket);
      const pending: string[] = [];
      const { promise: ended, resolve: end } = Promise.withResolvers<Socket.CloseEvent>();
      let delivered = Promise.resolve();

      const deliver = (frame: string | Uint8Array | Socket.CloseEvent) => {
        delivered = delivered.then(() => Effect.runPromise(Effect.ignore(writer.write(frame))));

        return delivered;
      };

      upstream.addEventListener("open", () => {
        for (const frame of pending.splice(0)) upstream.send(frame);
      });
      // Text passes as text; the view socket's frames (ADR 0047) pass as bytes.
      upstream.addEventListener("message", (event: MessageEvent) => {
        const data: unknown = event.data;

        void deliver(
          data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : data instanceof Uint8Array
              ? data
              : String(data),
        );
      });
      upstream.addEventListener("close", (event: CloseEvent) =>
        end(new Socket.CloseEvent(clientCode(event.code), event.reason)),
      );
      upstream.addEventListener("error", () =>
        end(new Socket.CloseEvent(1011, "agent unavailable")),
      );

      const timer = setTimeout(
        () => end(new Socket.CloseEvent(RELAY_CLOSE.renew, "renew")),
        lifetimeMs,
      );

      const fromClient = pull.pipe(
        Effect.tap((frames) =>
          Effect.sync(() => {
            for (const frame of frames)
              if (upstream.readyState === WebSocket.OPEN) upstream.send(frame);
              else pending.push(frame);
          }),
        ),
        Effect.forever,
        // The desktop closed its socket.
        Effect.catch(() => Effect.succeed(null)),
      );

      const closed = yield* Effect.raceFirst(
        fromClient,
        Effect.promise(() => ended),
      );

      clearTimeout(timer);

      if (closed) {
        upstream.close(closed.code === 1011 ? 1000 : closed.code, closed.reason);
        yield* Effect.promise(() => deliver(closed));
      } else upstream.close(1000, "desktop closed");
    }),
  );
