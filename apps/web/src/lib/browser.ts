import { mutationOptions } from "@tanstack/react-query";
import { browserView, type BrowserAction, type BrowserView } from "@crm/core/browser";

export function browserBase(chatId: string, sessionId: string) {
  return `/api/chats/${encodeURIComponent(chatId)}/agent/eve/v1/browser/${encodeURIComponent(sessionId)}`;
}

export function browserActionOptions(base: string) {
  return mutationOptions({
    mutationKey: ["browser", base, "action"],
    gcTime: 0,
    mutationFn: async (action: BrowserAction) => {
      const response = await fetch(`${base}/action`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action),
      });

      if (!response.ok)
        throw new Error(
          "The browser action failed. Check the connection and take control before trying again.",
        );
    },
  });
}

/** External stream store; closed and discarded with the pane, including all screenshots. */
export function createBrowserStore(base: string) {
  let current: BrowserView | null = null;
  const listeners = new Set<() => void>();
  let source: EventSource | undefined;

  function emit() {
    for (const listener of listeners) listener();
  }

  let retry: ReturnType<typeof setTimeout> | undefined;

  function connect() {
    retry = undefined;
    source = new EventSource(`${base}/stream`);
    source.addEventListener("message", (event) => {
      try {
        const value = browserView.safeParse(JSON.parse(event.data));
        current = value.success ? value.data : null;
      } catch {
        current = null;
      }

      emit();
    });

    source.addEventListener("error", () => {
      current = null;
      source?.close();
      source = undefined;

      if (listeners.size) retry = setTimeout(connect, 3000);
      emit();
    });
  }

  return {
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);

      if (!source && retry === undefined) connect();

      return () => {
        listeners.delete(listener);

        if (!listeners.size) {
          source?.close();
          clearTimeout(retry);
          retry = undefined;
          source = undefined;
          current = null;
        }
      };
    },
  };
}
