import { expect, test } from "bun:test";
import { RELAY_CLOSE } from "@comp/core/browser-relay";
import { Effect } from "effect";
import { Socket } from "effect/socket";
import { pipeRelaySocket } from "./relay-socket.ts";

const closed = () =>
  new Socket.SocketError({ reason: new Socket.SocketCloseError({ code: 1000 }) });

/** The desktop's socket as the API sees it: frames the test feeds in, frames written out. */
function desktopSocket() {
  const incoming: (string | null)[] = [];
  const written: (string | Socket.CloseEvent)[] = [];
  let wake: (() => void) | undefined;

  const pull = Effect.callback<readonly [string, ...string[]], Socket.SocketError>((resume) => {
    const next = () => {
      const frame = incoming.shift();

      if (frame === undefined) {
        wake = next;

        return;
      }

      wake = undefined;
      resume(frame === null ? Effect.fail(closed()) : Effect.succeed([frame]));
    };

    next();
  });

  const socket = Socket.make({
    reader: Effect.succeed({ pull, upgrade: () => Effect.void }),
    writer: Effect.succeed({
      write: (chunk) =>
        Effect.sync(() => {
          written.push(chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : chunk);
        }),
      writeAll: (chunks) =>
        Effect.sync(() => {
          for (const chunk of chunks)
            written.push(chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : chunk);
        }),
    }),
  });

  return {
    socket,
    written,
    feed(frame: string | null) {
      incoming.push(frame);
      wake?.();
    },
  };
}

/** The agent's socket: opens when told, records what it's sent and how it was closed. */
class AgentSocket extends EventTarget {
  readyState: 0 | 1 | 2 | 3 = 0;
  readonly sent: string[] = [];
  closedWith: number | undefined;

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  send(data: string) {
    this.sent.push(data);
  }

  serve(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
  }

  hangUp(code: number) {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code, reason: "refused" }));
  }
}

const closeCodes = (written: (string | Socket.CloseEvent)[]) =>
  written.flatMap((frame) => (Socket.isCloseEvent(frame) ? [frame.code] : []));

test("frames pass both ways; ones sent before the agent opens wait for it", async () => {
  const desktop = desktopSocket();
  const agent = new AgentSocket();
  const piped = Effect.runPromise(pipeRelaySocket(desktop.socket, agent));

  desktop.feed('{"t":"down"}');
  await Bun.sleep(5);
  expect(agent.sent).toEqual([]);
  agent.open();
  expect(agent.sent).toEqual(['{"t":"down"}']);
  agent.serve('{"t":"ack","ack":1}');
  desktop.feed(null);
  await piped;
  expect(desktop.written).toEqual(['{"t":"ack","ack":1}']);
  expect(agent.closedWith).toBe(1000);
});

test("the agent's refusal reaches the desktop with its code", async () => {
  const desktop = desktopSocket();
  const agent = new AgentSocket();
  const piped = Effect.runPromise(pipeRelaySocket(desktop.socket, agent));

  agent.open();
  agent.hangUp(RELAY_CLOSE.conflict);
  await piped;
  expect(closeCodes(desktop.written)).toEqual([RELAY_CLOSE.conflict]);
});

test("a socket ends at its lifetime, so the desktop gets a new ticket", async () => {
  const desktop = desktopSocket();
  const agent = new AgentSocket();
  agent.open();
  await Effect.runPromise(pipeRelaySocket(desktop.socket, agent, 20));
  expect(closeCodes(desktop.written)).toEqual([RELAY_CLOSE.renew]);
  expect(agent.closedWith).toBe(RELAY_CLOSE.renew);
});

test("the view socket's binary frames pass through as bytes", async () => {
  const desktop = desktopSocket();
  const agent = new AgentSocket();
  const piped = Effect.runPromise(pipeRelaySocket(desktop.socket, agent));

  agent.open();
  agent.dispatchEvent(
    new MessageEvent("message", { data: new Uint8Array([0, 0, 0, 2, 7]).buffer }),
  );
  desktop.feed(null);
  await piped;
  expect(desktop.written[0]).toEqual(new TextDecoder().decode(new Uint8Array([0, 0, 0, 2, 7])));
});
