# Pass-through frame stream over WebSockets

Status: done
Blocked by: 01, 03

## Why

Frames travel as base64 JSON through an HTTP poll, an encrypted Redis write, and a per-viewer SSE
poll. agent-browser already serves frames with ack pacing (newest frame wins, one in flight):
`node_modules/agent-browser/skill-data/core/references/streaming.md`.

## What

- **Worker → agent:** the worker connects to agent-browser's stream at
  `ws://127.0.0.1:<port>/?pacing=ack` and opens one WebSocket to the agent,
  `WS /eve/v1/browser-stream/:sessionId/ws` (bearer: the browser's token, as the relay's sandbox
  route checks it). Frames go as binary messages: a small header (seq, tab id, CSS size, capture
  time) plus the JPEG bytes. `tabs`, `url` and `status` go as JSON. The view state (owner,
  network, cookies imported, pointer) also moves to this socket, replacing the bridge's view
  POSTs.
- **Agent:** publishes each message on `crm:browser:<session>:view` (Redis pub/sub, AES-GCM
  encrypted, never stored). It keeps the latest state (not the frame) in Redis with a short TTL,
  so a new viewer starts with it.
- **Pane → API → agent:** `POST …/browser/:id/view/ticket`, then
  `WS …/browser/:id/view/ws?ticket=` through the API (the ADR 0045 pattern: single-use ticket,
  the full chat check, the API proxies as the caller and renews every 60 s). The pane gets the
  latest state, then a still, then live frames.
- **Acks:** the pane acks each frame it painted. The agent forwards acks to the worker, and the
  worker forwards them to agent-browser, so one frame is in flight end to end. With several viewers
  (two windows), the worker acks for the slowest active one, at most one frame behind.
- Remove: the SSE route `GET …/stream`, `image` from the view in Redis, the 180 ms bridge view
  POSTs, and the dev front's SSE path.
- Turn off permessage-deflate on these sockets (JPEG is already compressed), in the API proxy and
  the dev front.

## Tests

- Agent: relay a frame from a worker socket to two viewer sockets across a memory pub/sub; acks
  flow back; a viewer that stops acking gets no more frames, and the others keep theirs.
- Pane: binary frame parse, ack after paint (painter callback).
- API: the ticket and proxy rules (reuse 0045's tests' shape).

## Done when

- 01 rerun: up to 30 fps when animating, click-to-paint under ~150 ms locally, and no Redis writes
  per frame.
- `bun run check` passes, and docs/browser-agent.md describes the stream.

## Comments

Done (ADR 0047). Worker → agent WS, Redis pub/sub bus, pane view socket via API ticket, one frame in flight.
