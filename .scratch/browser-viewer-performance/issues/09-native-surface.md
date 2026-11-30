# Native surface: WebContentsView host, slots, parking, overlays, guard

Status: open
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
