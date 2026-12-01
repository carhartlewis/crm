# Canvas painter outside React

Status: done

## Why

Every frame today is a JSON parse and schema check of a multi-megabyte string, a React render of
the whole `BrowserViewer`, and a main-thread decode of a `data:` URL.

## What

- `apps/web/src/lib/browser-painter.ts`: `createFramePainter(canvas)` takes JPEG bytes, decodes
  with `createImageBitmap(new Blob([bytes]))`, one decode at a time, keeps only the newest waiting
  frame, draws with `drawImage`, then `bitmap.close()`. It resizes the backing store to the
  bitmap. No React state per frame.
- `lib/browser.ts` store: split it in two. The **frame channel** hands frames straight to the
  painter. The **state channel** (tabs, URL, title, owner, network, viewport, pointer) is what
  `useSyncExternalStore` reads, and it emits only when a field changes (shallow compare).
- `Viewport` renders a `<canvas>` (ref) instead of `<img>`, and keeps the click mapping. The
  sharpened still (`takeStill`) paints the same way.
- Until 05, frames still arrive base64 in the SSE view. Decode them to bytes once and skip the
  schema check on the image field.

## Tests

- The painter with a fake `createImageBitmap`: one decode at a time, the newest waiting frame
  wins, bitmaps are closed.
- The store emits for state changes, not for frame-only updates.

## Done when

- Rendering a frame causes no React commit (React DevTools profiler, or a render counter in a test).
- 01's frame rate and click-to-paint are no worse, and main-thread time per frame is lower.

## Comments

Done. `lib/browser-painter.ts`: createImageBitmap + canvas, outside React, latest-wins decode.
