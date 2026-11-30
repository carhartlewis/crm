import { relaySocketServer, type RelaySocketOptions } from "./relay-socket.ts";

/**
 * A client WebSocket connected straight to the agent's relay socket server, for tests. It opens
 * on the next tick, delivers each side's frames on a later tick, as a network does, and `drop`
 * cuts the connection without a close handshake.
 */
export class TestRelaySocket extends EventTarget {
  readyState = 0;
  readonly sent: string[] = [];
  private dropped = false;
  private readonly server: ReturnType<typeof relaySocketServer>;

  constructor(options: RelaySocketOptions) {
    super();
    this.server = relaySocketServer(
      {
        // Frames sent before a close arrive before it, as on a real socket; a drop loses them.
        send: (data) =>
          setTimeout(() => {
            if (!this.dropped) this.dispatchEvent(new MessageEvent("message", { data }));
          }),
        close: (code, reason) => this.finish(code ?? 1000, reason ?? ""),
      },
      options,
    );
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }

  send(data: string) {
    if (this.readyState !== 1) return;
    this.sent.push(data);
    setTimeout(() => void this.server.message(data));
  }

  close(code = 1000, reason = "") {
    this.finish(code, reason);
  }

  /** The network went away: the agent's side ends, and the client sees an abnormal close. */
  drop() {
    this.dropped = true;
    this.finish(1006, "dropped");
  }

  private finish(code: number, reason: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.server.close();
    setTimeout(() => this.dispatchEvent(new CloseEvent("close", { code, reason })));
  }
}
