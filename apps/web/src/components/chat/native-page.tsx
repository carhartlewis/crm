import { useCallback, useMemo } from "react";
import { watchWhileVisible } from "../../lib/browser-watching.ts";
import {
  nativeBrowsers,
  type ActivitySource,
  type NativeDisplay,
  type PointerSource,
} from "../../lib/native-browser.ts";

/**
 * The Browser pane's page in native mode (ADR 0049): an empty slot. The root host lays the shown
 * tab's `<webview>` over it and follows it as it moves or resizes; leaving parks the tab.
 */
export function NativePage({
  chat,
  tab,
  interactive,
  cursor,
  display,
  pointer,
  activity,
  reveal,
  onWatching,
}: {
  chat: string;
  tab: string | undefined;
  interactive: boolean;
  cursor: boolean;
  display: NativeDisplay;
  pointer: PointerSource;
  activity: ActivitySource;
  /** Counts the pane's follows of the agent to another tab, so the host fades that tab in. */
  reveal: number;
  onWatching: () => void;
}) {
  const slot = useMemo(
    () => ({ tab, interactive, cursor, display, pointer, activity, reveal }),
    [tab, interactive, cursor, display, pointer, activity, reveal],
  );

  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;

      const detach = nativeBrowsers.attach(chat, slot);
      const measure = () => nativeBrowsers.measure(chat, node);
      let frame = 0;

      // Placing resizes the webviews and re-renders the host: inside the callback, that is a
      // ResizeObserver loop. The next frame places them instead.
      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(measure);
      });

      observer.observe(node);
      observer.observe(document.documentElement);
      globalThis.addEventListener("resize", measure);
      // Scrolling an ancestor moves the slot without resizing it.
      document.addEventListener("scroll", measure, true);
      measure();

      const stopWatching = watchWhileVisible(onWatching);

      return () => {
        stopWatching();
        cancelAnimationFrame(frame);
        observer.disconnect();
        globalThis.removeEventListener("resize", measure);
        document.removeEventListener("scroll", measure, true);
        detach();
      };
    },
    [chat, slot, onWatching],
  );

  return <div ref={attach} className="min-h-0 flex-1 bg-muted/20" data-native-browser-slot />;
}
