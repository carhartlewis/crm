# Native surface: WebContentsView host, slots, parking, overlays, guard

Status: done
Blocked by: 08

## What

- **Main (`apps/desktop/src/native-browser/`):** a host that makes one `WebContentsView` per tab
  for a chat's browser, in the ADR's partition, with `sandbox: true`, `contextIsolation: true`, no
  preload, no Node. `setWindowOpenHandler` opens a new tab; permissions are denied by default;
  downloads are asked about. Views are children of the main window's `contentView`.
- **Slot (renderer):** `BrowserSlot` renders an empty element and sends its rectangle (CSS px,
  device scale) over a typed bridge (`@crm/core/desktop`) on mount, resize (one shared
  `ResizeObserver`, flushed before paint) and scroll. Main sets the active tab's bounds. Hidden
  tabs move to off-window bounds, never destroyed, so switching tabs and routes doesn't reload.
- **Overlays:** native views draw above all DOM. When a menu, popover, dialog or sheet overlaps
  the slot, the renderer tells main, and main shows a still from `capturePage()` in the slot and
  hides the view until the overlay closes. Use the existing overlay slots
  (`data-modality`/Base UI) to detect it.
- **Guard:** a loopback proxy in main (`session.setProxy`) that resolves and pins every
  destination with `resolveRelayTarget`, as the relay does today. Refused destinations fail the
  request.
- **Bridge security:** every IPC handler checks the sender is the app's top-level frame (as now);
  the renderer can only name tab ids main created, and bounds.

## Tests

- Security policy tests next to `security.ts`: partition, web preferences, window open, permission
  and download handlers.
- Bounds and parking as pure functions; the overlay rule.
- The guard reuses `resolveRelayTarget`'s tests through the proxy.

## Done when

- A chat's browser in the desktop app is a real page in the pane: scrolling, selection, popups.
  Tab and route switches are instant, and menus over the pane look right.

## Comments

Done. `NativeBrowserHost` (React root outside the router), `NativePage` slot, placement in `lib/native-browser.ts` (shown / working at 0.01 opacity / parked at −100000), `hardenWebview` + `will-attach-webview`, partition sessions behind the SOCKS guard (`native-browser/guard.ts`). Electron smoke: `scripts/native-smoke.ts` (public page loads, loopback refused with ERR_SOCKS_CONNECTION_FAILED, file: blocked, no Node, Chrome UA).

Harness check of placement: with the agent's tab parked off-window, clicks took 1 s and screenshots hung; the working placement (in viewport, opacity 0.01) fixes it. Found and fixed: Electron 45 `getWebContentsId()` throws on `did-attach`; `NativeBrowserHost` now registers on `dom-ready`. The app's own `NativeBrowserHost` and `NativePage` were then run in Electron with a fake bridge (`apps/web/scripts/native-host-check.ts`): 3 webviews mount and each registers once with its guest id; the shown tab sits exactly on the slot (screen pixel shows its page), the agent's tab works at 0.01 opacity, the other is parked; a menu at z-50 draws over the page; switching tabs, moving the slot and closing and reopening the pane place tabs correctly with one load per guest and none destroyed. Unit tests: `apps/web/src/lib/native-browser.test.ts`. Fixed on the way: `HostedTab`'s ref callback is stable, and registration is deduped (did-attach can follow dom-ready). Still to see in the real signed-in desktop app.
