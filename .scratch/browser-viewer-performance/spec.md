# Browser pane: native speed, live cursor, instant tabs

Context: [docs/browser-agent.md](../../docs/browser-agent.md), ADR 0043 and 0045 (relay), and T3
Code's preview browser (pingdotgg/t3code, read 2026-11-30). Decision record to write: ADR 0046
(native browser in the desktop app, ticket 08).

## Problem

The Browser pane feels slow next to T3 Code's: frames stutter, a click takes about a second to
show, switching tabs blanks the page, and nothing shows what the agent is doing.

How a frame reaches the pane today:

| Step | Where | Cost |
| --- | --- | --- |
| agent-browser's stream gives the worker a JPEG | `worker.ts` (`stream` socket) | fine: the stream server already keeps only the newest frame |
| The worker POSTs the whole view as JSON, the JPEG in base64, to `/browser-bridge` | `worker.ts` `exchange` | at most every 180 ms |
| The agent encrypts the view and writes it to Redis | `channels/browser.ts`, `broker.ts` | encryption and a Redis write per frame |
| A per-viewer SSE route reads Redis every 180 ms, decrypts, resends the whole JSON | `GET …/stream` | up to 180 ms more; one Redis read per viewer every 180 ms |
| The pane parses and validates the JSON, re-renders `BrowserViewer`, decodes `<img src="data:…">` on the main thread | `lib/browser.ts`, `browser-viewer.tsx` | main-thread work and a React render per frame |

How a click reaches the page:

| Step | Cost |
| --- | --- |
| POST `…/action` → API → agent → Redis queue | a few round trips |
| The worker takes it on its next bridge poll | up to 180 ms |
| The worker spawns an `agent-browser` process to run it | tens to hundreds of ms per action |
| The action route polls Redis for the result | 250 ms steps |
| The new frame comes back through the frame path | up to ~400 ms |

A tab switch takes the click path, then the worker clears the image and waits for new frames.

## What T3 Code does

- **Desktop: a real browser, no pixels sent.** Each tab is a native Electron guest kept mounted at
  the app root. React only moves it to an empty slot's position, and hidden tabs are parked
  off-screen. The agent drives the same page with Playwright through a CDP relay into the guest's
  debugger. Switching tabs is instant because nothing reloads.
- **Web: the newest frame wins at every step.** CDP screencast as raw JPEG bytes on one binary
  WebSocket, compression off, one frame in flight, frames sized to the viewer's canvas, half
  quality while scrolling and a sharp still when settled, `createImageBitmap` painted to a canvas
  outside React, pointer moves batched per animation frame and merged on the server, input sent
  straight to CDP.
- **Agent cursor.** The server resolves the target's box centre, sends `{phase, x, y, sequence}`
  to viewers, waits ~160 ms, then acts. The pane slides an SVG pointer with a 150 ms `translate3d`
  transition, pings on clicks, and fades after 700 ms.

## Outcome

1. A click in the pane shows on the page within ~150 ms on the sandbox browser, and at native
   speed in the desktop app.
2. The sandbox browser streams at up to 30 fps, and scrolling stays smooth.
3. Switching tabs shows the tab at once.
4. A cursor shows where the agent is about to act, with a ripple on clicks.
5. In the desktop app, the page is a real browser: native scrolling, text selection, popups,
   native speed, your own network with no relay.
6. Nothing gets weaker: takeover, the hand-back on a message, private-network blocking,
   per-member ownership, sign-in import, permissions and the agent's tools keep working.

## Non-goals

- Changing the agent's tools: they stay agent-browser commands and snapshot refs.
- Video codecs or WebRTC. JPEG frames over WebSockets, as T3 does.
- Anti-detection changes (handled separately).

## Design

### Phase 1: quick wins on what we have (tickets 01–04)

- **Baseline (01).** Measure click-to-paint, frame rate, tab switch time and Redis load first,
  with Playwright, so every later ticket reports before and after.
- **Agent cursor (02).** Before a pointer action (`click`, `dblclick`, `hover`, `fill`, `type`,
  `check`, `select`, `drag`, `mouse`), the worker resolves the target point with `get box @ref`
  (or takes the coordinates), publishes `pointer: { phase, x, y, sequence }`, waits 160 ms, then
  acts. The pane draws the cursor in page coordinates mapped to the frame: a 150 ms `translate3d`
  transition with our `ease-out` token, a keyed ripple on click, fading after 700 ms, and
  opacity-only under reduced motion. In phase 1 the pointer rides the view; it moves to the stream
  in 05.
- **Canvas painter (03).** Frames go to a `<canvas>` through `createImageBitmap`, one decode at a
  time, newest waiting frame wins, painted outside React. The store splits frames from state
  (tabs, URL, owner), so React renders only when state changes.
- **Instant tab switching (04).** The pane keeps each tab's last frame and shows it at once when
  you switch, with the tab marked active optimistically. The worker sends a fresh still for the
  newly active tab instead of clearing the image.

### Phase 2: real streaming for the sandbox browser (tickets 05–07)

- **Pass-through stream (05).** The worker connects to agent-browser's stream with
  `?pacing=ack` and forwards frames and `tabs`/`url`/`status` over one WebSocket to the agent
  (`WS /eve/v1/browser-stream/:id/ws`, the browser's token). The agent publishes them on a
  per-session Redis channel. Frames are encrypted as now, but never stored. The pane opens
  `WS /eve/v1/browser/:id/view/ws` through the API with a single-use ticket, as the relay does
  (ADR 0045). Frames are binary, one in flight, and the pane's ack travels back to agent-browser,
  as its docs require behind a proxy ("forward the renderer's acks"). The SSE route, the image in
  the view and the frame in Redis go away.
- **Direct input and pushed commands (06).** The pane sends `input_mouse`/`input_keyboard` on the
  view socket, with moves batched per animation frame and wheel deltas summed. The worker checks
  control (the agent's tab needs Take control) and forwards them to agent-browser's stream server,
  which dispatches without waiting. No process per click, no queue. Commands that remain (tabs,
  navigation, cookies, control) reach the worker over its socket instead of a 180 ms poll, and
  their results come back on it instead of a 250 ms poll. The agent's own commands keep their path,
  pushed the same way.
- **Adaptive frames (07).** The pane caps frames with `config.maxFps` (30), lowers it while
  scrolling, and asks for a sharp still when the page settles (today's `takeStill`, triggered
  from the stream). Frames match the pane's size through the viewport the pane already sets.

### Phase 3: a real browser in the desktop app (tickets 08–12)

- **ADR 0046 (08).** In the desktop app a chat's browser is a native Chromium view owned by
  Electron's main process. Its network is the person's own, so the relay isn't needed. The sandbox
  browser (phase 2) stays for web chats and chats opened without the app.
- **Native surface (09).** One `WebContentsView` per tab, made by main: no `<webview>`, per the
  security checklist. The pane renders an empty slot and reports its rectangle over IPC, and main
  sets the view's bounds to match. Switching tabs moves views without reloading, and hidden tabs
  are parked off-screen. Native views draw above all page DOM, so when a menu, dialog or sheet
  covers the pane, main shows a still of the page (`capturePage`) in the slot and hides the view
  until it closes.
  - **Isolation:** a persistent partition per member and workspace, so sign-ins carry across
    chats; sandboxed, no preload, no Node, permissions denied by default, `window.open` into a new
    tab, downloads asked about.
  - **Network guard:** requests go through a loopback proxy in main that applies
    `resolveRelayTarget` (public addresses only, DNS pinned), so pages can't reach `localhost`,
    the office network or metadata addresses, and DNS rebinding is closed. Today's relay rules,
    applied locally.
- **CDP bridge (10).** agent-browser in the sandbox connects to a local CDP endpoint in the worker
  (`connect ws://127.0.0.1:<port>`). The worker carries CDP messages over the existing relay
  socket, as a new ordered, acknowledged frame type on the wire, to the desktop. Main attaches the
  tab's `webContents.debugger` and answers the browser-level `Target.*` and `Browser.*` methods
  itself, as T3's `CdpRelay` does. While the person has control, main refuses agent `Input.*` and
  navigation, so takeover holds.
- **Parity (11).** The cursor (02), the control states, the hand-back on a message, tab names,
  sign-in import (once into the partition, from the same Chrome reader) and the Browser options
  all work in native mode. `browser.network` reports `device`.
- **Measure and retire (12).** Measure against 01, update the docs and ADRs, and decide whether
  desktop chats still need the SOCKS relay. Remove it if nothing uses it.

## Tickets

| # | Ticket | Blocked by |
| --- | --- | --- |
| 01 | [Baseline: click-to-paint, fps, tab switch, Redis load](issues/01-baseline.md) | — |
| 02 | [Agent cursor](issues/02-agent-cursor.md) | — |
| 03 | [Canvas painter outside React](issues/03-canvas-painter.md) | — |
| 04 | [Instant tab switching](issues/04-instant-tabs.md) | 03 |
| 05 | [Pass-through frame stream over WebSockets](issues/05-stream-transport.md) | 01, 03 |
| 06 | [Direct input and pushed commands](issues/06-direct-input.md) | 05 |
| 07 | [Adaptive frames](issues/07-adaptive-frames.md) | 05 |
| 08 | [ADR 0046: native browser in the desktop app](issues/08-native-browser-adr.md) | 01 |
| 09 | [Native surface: WebContentsView host, slots, parking, overlays, guard](issues/09-native-surface.md) | 08 |
| 10 | [CDP bridge for the agent](issues/10-cdp-bridge.md) | 08 |
| 11 | [Native mode parity](issues/11-native-parity.md) | 02, 09, 10 |
| 12 | [Measure, document, retire](issues/12-measure-and-retire.md) | 06, 07, 11 |

Phase 1 can ship this week. Phases 2 and 3 can run in parallel after 01.

## Decisions to confirm

- **`WebContentsView`, not `<webview>`.** Our security checklist forbids `<webview>`, and Electron
  recommends `WebContentsView`. The cost is the overlay rule in 09 (a still while something covers
  the pane). The alternative is to supersede the checklist line and use `<webview>` as T3 does.
- **One persistent partition per member and workspace** for the native browser, so sign-ins
  persist across that member's chats in that workspace. Chrome import stays as the one-time way
  to fill it.
- **Frames through Redis pub/sub, encrypted, never stored**, because the worker's and the viewer's
  sockets land on different agent instances.
- **The 160 ms cursor lead** delays every agent pointer action by 160 ms, as in T3, so you can see
  where it acts. Turned off for workflow runs, where nobody watches.
