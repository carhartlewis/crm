/** What Chromium reports when a ResizeObserver callback resizes a shallower observed element. */
export const RESIZE_OBSERVER_NOTICE =
  "ResizeObserver loop completed with undelivered notifications.";

/** Where Bun's dev client posts each runtime error before its overlay shows it. */
const REPORT_PATH = "/_bun/report_error";

/** The part of `globalThis` the filter wraps. */
export interface FetchTarget {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const requestPath = (input: RequestInfo | URL) => {
  const url = input instanceof Request ? input.url : String(input);

  return URL.canParse(url, "https://dev.invalid")
    ? new URL(url, "https://dev.invalid").pathname
    : "";
};

/** Whether a request is Bun's dev client reporting the ResizeObserver loop notice. */
export function isResizeObserverReport(input: RequestInfo | URL, init?: RequestInit) {
  const body = init?.body;

  return (
    requestPath(input) === REPORT_PATH &&
    body instanceof ArrayBuffer &&
    new TextDecoder().decode(body).includes(RESIZE_OBSERVER_NOTICE)
  );
}

/**
 * Keeps the browser's ResizeObserver loop notice out of Bun's dev overlay. It is not an
 * exception: the browser delivers the held notifications on the next frame. Chromium still sends
 * it to `window` as an error event, and the overlay shows every error event as a crash.
 *
 * Bun's dev client listens on `window` before the app loads, and listeners on the event's own
 * target run in the order they were added, so no app listener can stop the event first. The
 * client posts each error to the dev server and shows the overlay only once that answers; a
 * failed post is logged and dropped. So the notice's report fails here, and only that report.
 */
export function ignoreResizeObserverNotice(target: FetchTarget) {
  const original = target.fetch;

  target.fetch = (input, init) =>
    isResizeObserverReport(input, init)
      ? Promise.reject(new Error("Not reported: the ResizeObserver loop notice is harmless"))
      : original(input, init);

  return () => {
    target.fetch = original;
  };
}
