# Back off empty exchanges on both sides

Status: resolved

## Why

The desktop side polls every 100 ms whenever a socket is open, and Chromium's keep-alive
connections stay open while idle. The sandbox side polls every 100 ms, always. This is the stopgap
until 04–05 replace polling. It is a few lines per side, so it ships before them.

## What

- Add one shared backoff to `@crm/core/browser-relay`, a pure function with no timers:
  `nextDelay(previous, moved)`. Steps: 100 → 250 → 500 → 1000 → 2000 ms, with a 2 s cap while
  sockets are open. "Moved" means the exchange sent or received at least one frame, and it
  resets the delay to 100 ms.
- `apps/desktop/src/browser-relay.ts`: replace the fixed `100 : 1000` delay. With no sockets, keep
  the 1 s cap so `browser:` state (01) and leases stay fresh.
- `apps/agent/shared/browser/relay-proxy.ts`: replace the fixed 100 ms delay. When a new local
  SOCKS client connects, wake the loop at once, so a new page load doesn't wait up to 2 s for
  its `open` frame.
- Same wake on the desktop side: a local socket's data or close pushes a frame, and that should cut
  the current wait short. Use an `AbortController` per wait that `push` triggers.

## Tests

- `nextDelay` steps and resets (`packages/core/src/browser-relay/*.test.ts`).
- Desktop and sandbox relay tests: with injected request functions, empty exchanges space out, and
  a pushed frame is sent without waiting out the current delay.

## Done when

- An idle open browser costs ≤ 1 request/s per side after ~4 s of quiet. Measure with Redis
  MONITOR (see spec).
- `bun run check` passes.

## Comments

2026-11-30, resolved by 04–05. The whole spec shipped in one change, and ticket 05 removes this
backoff because no polling remains, so it was never committed on its own. The acceptance goal
(an idle open browser costs ≤ 1 request/s per side) is exceeded. Measured with the real clients
and Redis: idle with no connections, 0 requests started in 10 s (one per 20 s hold). Idle with a
keep-alive connection, 0.3 requests/s per side. Before: 10.7 and 18.4 requests/s. The "wake at
once when a frame is pushed" part lives on as `RelayWire.sendable()`, which the uplink loops
await.
