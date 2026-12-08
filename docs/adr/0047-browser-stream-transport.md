# 0047: The Browser pane streams over WebSockets with one frame in flight

**Status:** accepted (2026-11). Superseded in part by
[0065](0065-the-pane-shows-what-the-agent-does.md): while a shot holds the view, the worker acks
frames no pane saw and drops the person's mouse and wheel input; the sandbox pane says it
watches, as a native pane does; activity messages share the socket.

## Context

The Browser pane showed the sandbox browser through an SSE stream of base64 JPEGs that the worker
POSTed to the agent (`/browser-bridge`), with every frame and every input through Redis keys and
React state. The baseline (`apps/agent/scripts/browser-perf.ts`, ticket 01 of
`.scratch/browser-viewer-performance`) measured a median click-to-paint of 511 ms, a 261 ms action
round trip, 340 ms tab switches and 5.4 fps while a page animated. T3 Code's pane feels instant
because input goes straight to the browser and frames are paced by the viewer.

## Decision

- **Worker → agent.** The sandbox worker reads agent-browser's own stream
  (`?pacing=ack&maxFps=30`) and sends frames (binary: a 4-byte header length, a JSON header, the
  JPEG) and JSON state, results and pointers over one WebSocket,
  `/eve/v1/browser-stream/:session/ws`, with the browser's bearer token. The upgrade is always
  accepted; a bad token closes with 4401 so the worker stops.
- **Agent ↔ pane.** The agent publishes on Redis pub/sub (`bus.ts`), AES-GCM encrypted and never
  stored. A pane connects `/eve/v1/browser/:session/view/ws` through the API with a single-use
  ticket (`POST …/view/ticket`), on the relay's socket pipe (ADR 0045), renewed every minute.
- **One frame in flight.** The agent sends a pane its next frame only after the pane acks the last
  (a newer frame replaces one that waits), and forwards acks to the worker and on to agent-browser,
  so the browser streams at the pace of the panes that paint. A hidden pane asks for 0 fps.
- **Input goes direct.** Mouse, wheel, keys and text go over the view socket to agent-browser's
  `input_mouse` / `input_keyboard` (text one character per `char`: Chromium inserts nothing for a
  multi-character one). Pointer moves and wheel deltas merge per animation frame.
- **Painting stays out of React.** Frames decode with `createImageBitmap` and draw to a canvas;
  the last frame of each tab is kept, so a tab switch paints at once.
- **Commands** (navigation, tabs, cookies, control) are still queued in Redis, but a bus wake pushes
  them to the worker at once and results wake the sender (1 s fallback read). The view state, not
  the image, is still written to the `view` key (EX 30).
- **The agent's cursor.** Before a pointer command the worker scrolls the target into view, reads
  its box, sends a `pointer`, and waits 160 ms (+40 ms for a click), only while a pane acked within
  3 s (or a native pane says it watches, ADR 0049). `AgentCursor` in `@crm/ui` draws it.
- A sharp still (a screenshot at device scale) replaces the streamed frame once a page settles
  (200 ms after scrolling stops, 400 ms without frames).

## Consequences

- Measured after (same harness): click-to-paint 24 ms median, tab switch 54 ms, 28.8 fps animating.
  Redis use rises to 58 cmds/s while a page animates, all pub/sub.
- The `/browser-bridge` POST, the SSE stream and the `image` field are gone.
- Quality is daemon-wide in agent-browser, so adaptive frames only change the frame rate.
