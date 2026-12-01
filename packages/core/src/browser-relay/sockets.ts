import { duplexPair, type Duplex } from "node:stream";
import {
  RELAY_FRAME_BYTES,
  RELAY_HIGH_WATER,
  RELAY_LOW_WATER,
  RELAY_SOCKET_BUFFER_BYTES,
  type RelayFrame,
} from "./wire.ts";

/** A TCP socket, or an in-memory stream standing in for one (the desktop's native CDP, ADR 0049). */
export type RelayStream = Duplex & { setTimeout(ms: number, callback?: () => void): void };

/** Memory streams never time out; the relay's own staleness rules end them. */
const noTimeout = () => undefined;

/**
 * Two connected in-memory streams: one for RelaySockets, one for this process. They never time
 * out; the relay's own staleness rules end them.
 */
export function memoryStreams(): [RelayStream, RelayStream] {
  const [first, second] = duplexPair();

  return [
    Object.assign(first, { setTimeout: noTimeout }),
    Object.assign(second, { setTimeout: noTimeout }),
  ];
}

/**
 * Calls `line` with each newline-ended line of text a stream carries: how CDP messages travel on
 * a relay stream (ADR 0049; JSON never holds a raw newline). A line over `limit` bytes ends it.
 */
export function readLines(stream: Duplex, line: (text: string) => void, limit = 64 * 1024 * 1024) {
  let buffered = "";

  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffered += chunk;

    if (buffered.length > limit) {
      stream.destroy();

      return;
    }

    let end = buffered.indexOf("\n");

    while (end !== -1) {
      const text = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);

      if (text) line(text);

      end = buffered.indexOf("\n");
    }
  });
}

/**
 * Bounded TCP streams with half-close support; TLS bytes are never interpreted. A socket stops
 * reading while the relay's backlog is deep, and reads again when `drain` sees it shrink.
 */
export class RelaySockets {
  readonly sockets = new Map<string, RelayStream>();
  private readonly paused = new Set<RelayStream>();
  constructor(
    private readonly send: (frame: RelayFrame) => void,
    private readonly backlog: () => number = () => 0,
  ) {}
  add(id: string, socket: RelayStream) {
    if (this.sockets.size >= 32 || this.sockets.has(id)) {
      socket.destroy();
      throw new Error("Too many browser connections");
    }

    this.sockets.set(id, socket);
    socket.setTimeout(30000, () => socket.destroy());
    socket.on("data", (data: Buffer) => {
      try {
        for (let offset = 0; offset < data.length; offset += RELAY_FRAME_BYTES)
          this.send({
            type: "data",
            id,
            data: data.subarray(offset, offset + RELAY_FRAME_BYTES).toString("base64"),
          });

        if (this.backlog() >= RELAY_HIGH_WATER) {
          socket.pause();
          this.paused.add(socket);
        }
      } catch {
        this.close();
      }
    });
    socket.on("end", () => this.emit({ type: "end", id }));
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      this.sockets.delete(id);
      this.paused.delete(socket);
      this.emit({ type: "close", id });
    });
  }
  receive(frame: RelayFrame) {
    const socket = this.sockets.get(frame.id);

    if (!socket) return;

    if (frame.type === "data") {
      if (socket.writableLength > RELAY_SOCKET_BUFFER_BYTES) socket.destroy();
      else socket.write(Buffer.from(frame.data, "base64"));
    } else if (frame.type === "end") socket.end();
    else if (frame.type === "close") socket.destroy();
  }
  /** Resumes paused sockets once the backlog is low; call after each acknowledged uplink. */
  drain() {
    if (!this.paused.size || this.backlog() > RELAY_LOW_WATER) return;

    for (const socket of this.paused) socket.resume();
    this.paused.clear();
  }
  private emit(frame: RelayFrame) {
    try {
      this.send(frame);
    } catch {
      this.close();
    }
  }
  close() {
    for (const socket of this.sockets.values()) {
      socket.removeAllListeners("close");
      socket.destroy();
    }

    this.sockets.clear();
    this.paused.clear();
  }
}
