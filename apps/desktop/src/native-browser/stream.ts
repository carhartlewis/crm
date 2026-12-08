import { NATIVE_CDP_PORT } from "@comp/core/browser-relay";
import { readLines, type RelayStream } from "@comp/core/browser-relay/sockets";
import { cdpConnection, type ScreenshotOptions } from "./cdp.ts";
import type { DecodePng } from "./screenshot-tiles.ts";
import type { NativeBrowsers } from "./host.ts";
import { noTrace, traceCdp, type Trace } from "./trace.ts";

/**
 * A stream the sandbox opened to a chat's native browser over the relay (ADR 0049): CDP for the
 * agent's driver on NATIVE_CDP_PORT. Any other port is refused.
 */
export function connectNativeStream(options: {
  browsers: NativeBrowsers;
  chat: string;
  stream: RelayStream;
  port: number;
  version: { product: string; userAgent: string };
  /** Joins the parts of a screenshot larger than the tab's pane (`wideScreenshot`). */
  decodePng?: DecodePng;
  /** Holds the person's view of a tab still while a screenshot widens its page (ADR 0065). */
  hold?: ScreenshotOptions["hold"];
  trace?: Trace;
}) {
  const { browsers, chat, stream, port, trace = noTrace } = options;

  if (!browsers.has(chat)) {
    trace("stream.refused", { chat, port, reason: "no browser for this chat here" });
    stream.destroy();

    return;
  }

  if (port !== NATIVE_CDP_PORT) {
    stream.destroy();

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
    { decodePng: options.decodePng, hold: options.hold },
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
