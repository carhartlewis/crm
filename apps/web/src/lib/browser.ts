import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { desktopBridge } from "@comp/core/desktop";
import { Option, Schema } from "effect";
import { browserActionError, type BrowserAction } from "@comp/core/browser";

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

      if (!response.ok) {
        const body = browserActionError.safeParse(await response.json().catch(() => null));

        throw new Error(
          body.data?.error ?? "The browser action failed. Check the connection and try again.",
        );
      }
    },
  });
}

/** The fields of `call.requested` that say the agent picked up the browser. */
const BrowserCall = Schema.Struct({
  type: Schema.Literal("call.requested"),
  data: Schema.Struct({
    callId: Schema.String,
    capability: Schema.Struct({ name: Schema.Literal("browser") }),
  }),
  scope: Schema.optional(Schema.Struct({ turnId: Schema.optional(Schema.String) })),
  meta: Schema.Struct({ at: Schema.String }),
});

const decodeBrowserCall = Schema.decodeUnknownOption(BrowserCall);

/**
 * The turn of a browser call requested after `since`, so the pane opens once per turn as the
 * agent starts browsing; calls replayed while catching up on a chat never open it.
 */
export function browserCallTurn(event: { readonly type: string }, since: number): string | null {
  return Option.match(decodeBrowserCall(event), {
    onNone: () => null,
    onSome: ({ data, scope, meta }) =>
      Date.parse(meta.at) < since ? null : (scope?.turnId ?? data.callId),
  });
}

export const BROWSER_ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

/** The fixed page size of the Desktop choice. */
export const DESKTOP_PAGE = { width: 1280, height: 800 } as const;

const BrowserDisplay = Schema.Struct({
  fit: Schema.Literals(["pane", "desktop"]),
  zoom: Schema.Literals(BROWSER_ZOOM_LEVELS),
});

export type BrowserDisplay = typeof BrowserDisplay.Type;

/** A choice kept per device in local storage, read through `useSyncExternalStore`. */
function localChoice<A>(key: string, schema: Schema.Codec<A, string>, fallback: A) {
  const decode = Schema.decodeUnknownOption(schema);
  let current: A | undefined;
  const listeners = new Set<() => void>();

  function read() {
    current ??= Option.getOrElse(
      decode(globalThis.localStorage?.getItem(key) ?? ""),
      () => fallback,
    );

    return current;
  }

  return {
    snapshot: read,
    server: () => fallback,
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    set(next: A) {
      current = next;
      globalThis.localStorage?.setItem(key, Schema.encodeSync(schema)(next));

      for (const listener of listeners) listener();
    },
  };
}

/** How every chat's browser pane sizes its page. */
export const browserDisplayStore = localChoice(
  "comp:browser-display",
  Schema.fromJsonString(BrowserDisplay),
  { fit: "pane", zoom: 1 } satisfies BrowserDisplay,
);

const SignInImport = Schema.Struct({
  mode: Schema.Literals(["ask", "always", "never"]),
  /** The sites chosen in the import dialog; null imports every site. */
  sites: Schema.NullOr(Schema.Array(Schema.String)),
});

export type SignInImport = typeof SignInImport.Type;

const ASK_FIRST: SignInImport = { mode: "ask", sites: null };

/**
 * Whether the desktop brings the person's browser cookies into each chat's browser, and for
 * which sites: asked once, then done for every chat (or never) until they change it.
 */
export const signInImportStore = localChoice(
  "comp:browser-cookie-import",
  Schema.fromJsonString(SignInImport),
  ASK_FIRST,
);

/** The browser whose cookies the desktop app can import, with browser icons; null elsewhere. */
export const signInSourceOptions = queryOptions({
  queryKey: ["desktop", "cookie-source"],
  queryFn: async () => {
    const bridge = desktopBridge();

    // An older desktop build has no import.
    return bridge && "browserCookieSites" in bridge ? bridge.browserCookieSource() : null;
  },
  staleTime: Number.POSITIVE_INFINITY,
});

/** The sites that browser has cookies for, read when the import dialog lists them. */
export const signInSitesOptions = queryOptions({
  queryKey: ["desktop", "cookie-sites"],
  queryFn: async () => (await desktopBridge()?.browserCookieSites()) ?? [],
  staleTime: 60_000,
});

export function importSignInsOptions(chatId: string, sessionId: string, partition?: string) {
  return mutationOptions({
    mutationKey: ["browser", chatId, sessionId, "sign-ins"],
    gcTime: 0,
    mutationFn: async (sites: readonly string[] | null) => {
      const bridge = desktopBridge();

      if (!bridge) throw new Error("Open this chat in the desktop app to import cookies.");

      try {
        return await bridge.importBrowserCookies(chatId, sessionId, sites, partition);
      } catch (error) {
        // Electron prefixes errors from main with the channel name.
        const message = error instanceof Error ? error.message : "";

        throw new Error(
          message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") ||
            "Couldn't import your cookies. Try again.",
          { cause: error },
        );
      }
    },
  });
}

/** The next zoom level in a direction, or the same level at either end. */
export function stepZoom(zoom: BrowserDisplay["zoom"], direction: 1 | -1) {
  const index = BROWSER_ZOOM_LEVELS.indexOf(zoom);

  return BROWSER_ZOOM_LEVELS[index + direction] ?? zoom;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The page size and device scale for a pane. Fit lays the page out at the pane's size divided by
 * the zoom; Desktop keeps 1280×800 and draws it at the pane's width. The scale makes still
 * frames sharp on a high-density screen.
 */
export function browserViewport(
  pane: { readonly width: number; readonly height: number },
  display: BrowserDisplay,
  pixelRatio: number,
) {
  const density = clamp(pixelRatio, 1, 2);

  if (display.fit === "desktop")
    return {
      ...DESKTOP_PAGE,
      scale: clamp(
        Math.round(density * Math.min(1, pane.width / DESKTOP_PAGE.width) * 100) / 100,
        0.25,
        4,
      ),
    };

  return {
    width: clamp(Math.round(pane.width / display.zoom), 320, 3840),
    height: clamp(Math.round(pane.height / display.zoom), 240, 3840),
    scale: clamp(Math.round(density * display.zoom * 100) / 100, 0.25, 4),
  };
}
