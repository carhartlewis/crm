import { expect, test } from "bun:test";
import {
  ignoreResizeObserverNotice,
  RESIZE_OBSERVER_NOTICE,
  type FetchTarget,
} from "./resize-observer-notice.ts";

/** Bun's dev client's report: the error's name, message and page as length-prefixed UTF-8. */
const report = (message: string) => new TextEncoder().encode(`\u0005error${message}/chat`).buffer;

function devClient() {
  const sent: string[] = [];

  const target: FetchTarget = {
    fetch: async (input) => {
      sent.push(String(input));

      return new Response("ok");
    },
  };

  return { sent, target };
}

test("Bun's report of the ResizeObserver notice fails, so the overlay never shows it", async () => {
  const { sent, target } = devClient();

  ignoreResizeObserverNotice(target);

  await expect(
    target.fetch("/_bun/report_error", { method: "POST", body: report(RESIZE_OBSERVER_NOTICE) }),
  ).rejects.toThrow("harmless");
  expect(sent).toEqual([]);
});

test("every other error, and every other request, still goes through", async () => {
  const { sent, target } = devClient();

  ignoreResizeObserverNotice(target);
  await target.fetch("/_bun/report_error", { method: "POST", body: report("boom") });
  await target.fetch("/api/chats", { method: "POST", body: report(RESIZE_OBSERVER_NOTICE) });

  expect(sent).toEqual(["/_bun/report_error", "/api/chats"]);
});

test("stops filtering once removed", async () => {
  const { sent, target } = devClient();

  ignoreResizeObserverNotice(target)();
  await target.fetch("/_bun/report_error", { body: report(RESIZE_OBSERVER_NOTICE) });

  expect(sent).toEqual(["/_bun/report_error"]);
});
