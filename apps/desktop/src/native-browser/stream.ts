import { NATIVE_CDP_PORT, nativeControl } from "@comp/core/browser-relay";
import { readLines, type RelayStream } from "@comp/core/browser-relay/sockets";
import { cdpConnection } from "./cdp.ts";
import type { NativeBrowsers } from "./host.ts";
import { noTrace, traceCdp, type Trace } from "./trace.ts";

/**
 * A stream the sandbox opened to a chat's native browser over the relay (ADR 0049): CDP for the
 * agent's driver on NATIVE_CDP_PORT, else the worker's control lines (who has the browser).
 */
export function connectNativeStream(options: {
  browsers: NativeBrowsers;
  chat: string;
  stream: RelayStream;
  port: number;
  version: { product: string; userAgent: string };
  trace?: Trace;
}) {
  const { browsers, chat, stream, port, trace = noTrace } = options;

  if (!browsers.has(chat)) {
    trace("stream.refused", { chat, port, reason: "no browser for this chat here" });
    stream.destroy();

    return;
  }

  if (port !== NATIVE_CDP_PORT) {
    readLines(
      stream,
      (line) => {
        try {
          const control = nativeControl.safeParse(JSON.parse(line));

          if (control.success) browsers.setOwner(chat, control.data.owner);
        } catch {
          stream.destroy();
        }
      },
      4096,
    );

    return;
  }

  const cdp = traceCdp((event, details) => trace(event, { chat, ...details }));

  const connection = cdpConnection(
    browsers.tabs(chat),
    (line) => {
      cdp.sent(line);

      if (!stream.destroyed) stream.write(`${line}\n`);
    },
    options.version,
    () => browsers.userHasControl(chat),
  );

  trace("cdp.open", { chat });
  readLines(stream, (line) => {
    cdp.received(line);
    void connection.message(line);
  });
  stream.once("close", () => {
    trace("cdp.close", { chat });
    connection.close();
  });
}
