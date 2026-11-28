import * as React from "react";

const MOBILE_QUERY = "(max-width: 767px)";

// Below this window width the icon rail holds the sidebar toggle and search, and the page header
// has no leading controls (sidebar.tsx). With the controls in the header, the content column
// reaches the 42rem narrow point at about 66rem; 72rem keeps room above that (ADR 0036).
const NARROW_WINDOW_QUERY = "(max-width: 1151px)";

function mediaQueryStore(query: string) {
  return {
    subscribe(onChange: () => void) {
      const list = window.matchMedia(query);

      list.addEventListener("change", onChange);

      return () => list.removeEventListener("change", onChange);
    },
    getSnapshot: () => window.matchMedia(query).matches,
    getServerSnapshot: () => false,
  };
}

const mobile = mediaQueryStore(MOBILE_QUERY);
const narrowWindow = mediaQueryStore(NARROW_WINDOW_QUERY);

export function useIsMobile() {
  return React.useSyncExternalStore(mobile.subscribe, mobile.getSnapshot, mobile.getServerSnapshot);
}

/** A desktop window too narrow for the page header's leading controls beside the icon rail. */
export function useIsNarrowWindow() {
  return React.useSyncExternalStore(
    narrowWindow.subscribe,
    narrowWindow.getSnapshot,
    narrowWindow.getServerSnapshot,
  );
}
