import { loadFonts } from "@comp/ui/lib/fonts";
import { applyInitialTheme } from "@comp/ui/components/theme-provider";
import { trackInputModality } from "@comp/ui/lib/input-modality";
import { desktopBridge } from "@comp/core/desktop";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { router } from "./router.tsx";
import { dismissSplash } from "./splash.ts";
import { ignoreResizeObserverNotice } from "./lib/resize-observer-notice.ts";

// Bun's dev overlay shows the browser's harmless ResizeObserver loop notice as a crash.
if (import.meta.hot) ignoreResizeObserverNotice(globalThis);

// Clean launch: correct theme on the first frame, and text that enters in its final font
// rather than swapping mid-animation. The font is local (~29 kB); the wait is capped.
const desktop = desktopBridge();

if (desktop) document.documentElement.dataset["desktop"] = desktop.platform;

applyInitialTheme();

// Keyboard-opened overlays and ⌘B snap instead of animating (globals.css).
trackInputModality();

const fontWait = new Promise<void>((resolve) => setTimeout(resolve, 300));

if (!desktop) await Promise.race([loadFonts().catch(() => undefined), fontWait]);

const root = document.getElementById("root");

if (!root) throw new Error("index.html is missing #root");

dismissSplash(router);

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

// The desktop app's chat browser tabs (ADR 0049): one root outside the router, so a route change
// never unmounts a page. Loaded only where the desktop bridge offers it.
if (desktopBridge()?.nativeBrowser) {
  const host = document.createElement("div");

  document.body.append(host);
  void import("./components/chat/native-browser-host.tsx").then(({ NativeBrowserHost }) =>
    createRoot(host).render(
      <StrictMode>
        <NativeBrowserHost />
      </StrictMode>,
    ),
  );
}
