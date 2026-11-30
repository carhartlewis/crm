import type { Socket } from "node:net";
import {
  RELAY_FRAME_BYTES,
  RELAY_HIGH_WATER,
  RELAY_LOW_WATER,
  RELAY_SOCKET_BUFFER_BYTES,
  type RelayFrame,
} from "./wire.ts";

/**
 * Bounded TCP streams with half-close support; TLS bytes are never interpreted. A socket stops
 * reading while the relay's backlog is deep, and reads again when `drain` sees it shrink.
 */
export class RelaySockets {
  readonly sockets = new Map<string, Socket>();
  private readonly paused = new Set<Socket>();
  constructor(
    private readonly send: (frame: RelayFrame) => void,
    private readonly backlog: () => number = () => 0,
  ) {}
  add(id: string, socket: Socket) {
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
