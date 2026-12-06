import { RELAY_CLOSE } from "@comp/core/browser-relay";
import { Deferred, Effect, Queue } from "effect";
import { Socket } from "effect/socket";
import type { AgentSocket } from "../domains/chats/chat-agent.ts";
import { RELAY_SOCKET_LIFETIME_MS } from "../domains/chats/chats.ts";

/** A close code the client may receive: application codes and a normal close pass through. */
const clientCode = (code: number) => (code === 1000 || (code >= 3000 && code < 5000) ? code : 1011);

type Frame = string | Uint8Array | Socket.CloseEvent;

/**
 * Carries frames both ways between the desktop's (or pane's) socket and the agent's until either closes or
 * the lifetime runs out, then closes both with the reason. Frames the desktop sends before the
 * agent's socket opens wait for it; frames the agent sends reach the desktop in order, before the
 * close.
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
      // The agent's socket calls back; its frames and its close wait here for the effect.
      const outbox = yield* Queue.unbounded<Frame>();
      const agentClosed = yield* Deferred.make<Socket.CloseEvent>();
      const write = (frame: Frame) => Effect.ignore(writer.write(frame));

      upstream.addEventListener("open", () => {
        for (const frame of pending.splice(0)) upstream.send(frame);
      });
      // Text passes as text; the view socket's frames (ADR 0047) pass as bytes.
      upstream.addEventListener("message", (event: MessageEvent) => {
        const data: unknown = event.data;

        Queue.offerUnsafe(
          outbox,
          data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : data instanceof Uint8Array
              ? data
              : String(data),
        );
      });
      upstream.addEventListener("close", (event: CloseEvent) =>
        Deferred.doneUnsafe(
          agentClosed,
          Effect.succeed(new Socket.CloseEvent(clientCode(event.code), event.reason)),
        ),
      );
      upstream.addEventListener("error", () =>
        Deferred.doneUnsafe(
          agentClosed,
          Effect.succeed(new Socket.CloseEvent(1011, "agent unavailable")),
        ),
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

      // A frame taken from the outbox is always written, even when the race ends meanwhile.
      const toClient = Effect.uninterruptibleMask((restore) =>
        Effect.flatMap(restore(Queue.take(outbox)), write),
      ).pipe(Effect.forever);

      const lifetime = Effect.as(
        Effect.sleep(lifetimeMs),
        new Socket.CloseEvent(RELAY_CLOSE.renew, "renew"),
      );

      const closed = yield* Effect.raceAll([
        fromClient,
        toClient,
        Deferred.await(agentClosed),
        lifetime,
      ]);

      // What the agent sent before the end still reaches the desktop, before the close.
      for (const frame of yield* Queue.clear(outbox)) yield* write(frame);

      if (closed) {
        upstream.close(closed.code === 1011 ? 1000 : closed.code, closed.reason);
        yield* write(closed);
      } else upstream.close(1000, "desktop closed");
    }),
  );
