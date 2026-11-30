import { expect, test } from "bun:test";
import { RelayRefused, runRelayLink, type RelayLinkOptions } from "./link.ts";
import { RELAY_CLOSE, RelayWire, type RelayDownAnswer, type RelayServerMessage } from "./wire.ts";

const lease = "a".repeat(32);

/** A socket the test drives: it opens on the next tick and records what the link sends. */
class FakeSocket extends EventTarget {
  readyState = 0;
  readonly sent: string[] = [];

  constructor() {
    super();
    setTimeout(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }

  send(data: string) {
    this.sent.push(data);
  }

  serve(message: RelayServerMessage) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.dispatchEvent(new CloseEvent("close", { code, reason })));
  }
}

function options(overrides: Partial<RelayLinkOptions>): RelayLinkOptions {
  const wire = new RelayWire(lease);

  return {
    wire: () => wire,
    receive: () => {},
    drained: () => {},
    answered: () => {},
    post: async () => new Response(null, { status: 503 }),
    socket: null,
    refused: () => "retry",
    unreachable: () => false,
    signal: new AbortController().signal,
    ...overrides,
  };
}

test("two sockets that fail to open switch the link to HTTP long polling", async () => {
  const stop = new AbortController();
  let sockets = 0;
  const answers: RelayDownAnswer[] = [];

  const link = runRelayLink(
    options({
      signal: stop.signal,
      socket: async () => {
        sockets++;
        throw new Error("unreachable");
      },
      post: async (path) =>
        path === "down"
          ? Response.json({ lease, seq: 0, frames: [] })
          : new Response(null, { status: 503 }),
      answered: (answer) => {
        answers.push(answer);
        stop.abort();
      },
    }),
  ).catch(() => undefined);

  await link;
  expect(sockets).toBe(2);
  expect(answers).toEqual([{ lease, seq: 0, frames: [] }]);
}, 10000);

test("a refused ticket ends the link when the end says stop", async () => {
  const link = runRelayLink(
    options({
      socket: async () => {
        throw new RelayRefused(404);
      },
      refused: (status) => (status === 404 ? "stop" : "retry"),
    }),
  );

  expect(link).rejects.toBeInstanceOf(RelayRefused);
});

test("a socket acks the first batch it's pushed and passes on the desktop's new lease", async () => {
  const stop = new AbortController();
  const socket = new FakeSocket();
  const refusals: [number, string | undefined][] = [];
  const received: string[] = [];
  const newLease = "c".repeat(32);

  const link = runRelayLink(
    options({
      signal: stop.signal,
      socket: async () => socket,
      receive: (frame) => received.push(frame.type),
      refused: (status, named) => {
        refusals.push([status, named]);
        stop.abort();

        return "retry";
      },
    }),
  ).catch(() => undefined);

  await Bun.sleep(5);
  // The link says hello first.
  expect(JSON.parse(socket.sent[0]!)).toEqual({ t: "down", lease, ack: 0, hello: true });
  socket.serve({ t: "down", lease, seq: 1, frames: [{ type: "end", id: "b".repeat(32) }] });
  expect(received).toEqual(["end"]);
  expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ t: "down", lease, ack: 1 });

  socket.serve({ t: "lease", lease: newLease });
  await link;
  expect(refusals).toEqual([[RELAY_CLOSE.conflict, newLease]]);
});
