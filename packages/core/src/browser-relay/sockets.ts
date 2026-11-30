import type { Socket } from "node:net";
import type { RelayFrame } from "./wire.ts";

/** Bounded TCP streams with half-close support; TLS bytes are never interpreted. */
export class RelaySockets {
  readonly sockets = new Map<string, Socket>();
  constructor(private readonly send: (frame: RelayFrame) => void) {}
  add(id: string, socket: Socket) {
    if (this.sockets.size >= 32 || this.sockets.has(id)) {
      socket.destroy();
      throw new Error("Too many browser connections");
    }

    this.sockets.set(id, socket);
    socket.setTimeout(30000, () => socket.destroy());
    socket.on("data", (data: Buffer) => {
      try {
        for (let offset = 0; offset < data.length; offset += 16384)
          this.send({
            type: "data",
            id,
            data: data.subarray(offset, offset + 16384).toString("base64"),
          });
      } catch {
        this.close();
      }
    });
    socket.on("end", () => this.emit({ type: "end", id }));
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      this.sockets.delete(id);
      this.emit({ type: "close", id });
    });
  }
  receive(frame: RelayFrame) {
    const socket = this.sockets.get(frame.id);

    if (!socket) return;

    if (frame.type === "data") {
      if (socket.writableLength > 262144) socket.destroy();
      else socket.write(Buffer.from(frame.data, "base64"));
    } else if (frame.type === "end") socket.end();
    else if (frame.type === "close") socket.destroy();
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
  }
}
