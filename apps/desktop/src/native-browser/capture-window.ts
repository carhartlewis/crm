import { BrowserWindow } from "electron";
import { pageReadingOf, READ_PAGE_SCRIPT } from "@comp/core/evidence-capture";
import type { CapturePage } from "./capture-jobs.ts";
import { browserSession } from "./electron.ts";

/**
 * A scheduled capture's page in this app (ADR 0058): a hidden window in the member's browser
 * partition, so the page sees the session they signed in with, behind the same network guard
 * and page guards as a chat browser (main applies `guardBrowserPage` to any window in a browser
 * partition). No preload, no Node, sandboxed and isolated. It waits for the page and the expected
 * text, captures the whole page through its debugger, reads the facts and the reading the agent
 * judges (ADR 0061), and closes.
 */

const LOAD_TIMEOUT_MS = 45_000;
const SETTLE_MS = 2500;
const EXPECT_TIMEOUT_MS = 15_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const PAGE_FACTS = `JSON.stringify({
  w: innerWidth,
  h: innerHeight,
  s: devicePixelRatio,
  ua: navigator.userAgent,
  text: document.body ? document.body.innerText : "",
})`;

interface PageFacts {
  readonly w: number;
  readonly h: number;
  readonly s: number;
  readonly ua: string;
  readonly text: string;
}

function factsOf(json: string): PageFacts {
  const parsed: Partial<PageFacts> = JSON.parse(json);

  return {
    w: Number(parsed.w) || 1440,
    h: Number(parsed.h) || 900,
    s: Number(parsed.s) || 1,
    ua: String(parsed.ua ?? ""),
    text: String(parsed.text ?? ""),
  };
}

export function windowCapture(guardPort: () => Promise<number>): CapturePage {
  return async ({ partition, url, expectText, fullPage }) => {
    const ses = await browserSession(partition, await guardPort());

    const window = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      // The page gets the whole 1440 × 900, not that less a title bar.
      useContentSize: true,
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        // Hidden windows still lay out and paint.
        backgroundThrottling: false,
      },
    });

    const contents = window.webContents;

    try {
      await Promise.race([
        window.loadURL(url),
        wait(LOAD_TIMEOUT_MS).then(() => {
          throw new Error(`The page took longer than ${LOAD_TIMEOUT_MS / 1000} seconds to load.`);
        }),
      ]);

      await wait(SETTLE_MS);

      if (expectText) {
        const needle = JSON.stringify(expectText.toLowerCase());

        for (let waited = 0; waited < EXPECT_TIMEOUT_MS; waited += 500) {
          // oxlint-disable-next-line no-await-in-loop -- reads the page until the text shows.
          const found: boolean = await contents.executeJavaScript(
            `(document.body ? document.body.innerText : "").toLowerCase().includes(${needle})`,
          );

          if (found) break;

          // oxlint-disable-next-line no-await-in-loop -- as above.
          await wait(500);
        }
      }

      const facts = factsOf(await contents.executeJavaScript(PAGE_FACTS));
      const reading = pageReadingOf(String(await contents.executeJavaScript(READ_PAGE_SCRIPT)));
      const capturedAt = new Date().toISOString();

      contents.debugger.attach("1.3");

      try {
        const metrics: { cssContentSize?: { width: number; height: number } } =
          await contents.debugger.sendCommand("Page.getLayoutMetrics");

        const size = metrics.cssContentSize ?? { width: facts.w, height: facts.h };

        const shot: { data: string } = await contents.debugger.sendCommand(
          "Page.captureScreenshot",
          fullPage
            ? {
                format: "png",
                captureBeyondViewport: true,
                clip: {
                  x: 0,
                  y: 0,
                  width: Math.ceil(size.width),
                  height: Math.ceil(size.height),
                  scale: 1,
                },
              }
            : { format: "png" },
        );

        return {
          url: contents.getURL(),
          title: contents.getTitle(),
          capturedAt,
          viewport: { width: facts.w, height: facts.h, deviceScale: facts.s },
          userAgent: facts.ua,
          text: facts.text,
          reading,
          png: Uint8Array.fromBase64(shot.data),
        };
      } finally {
        contents.debugger.detach();
      }
    } finally {
      window.destroy();
    }
  };
}
