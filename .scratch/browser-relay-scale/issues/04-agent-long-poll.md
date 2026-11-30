# Agent: uplink and long-poll downlink routes

Status: resolved

## Why

One ordered exchange per side means a client must keep asking in case the other side has bytes.
Splitting sending from receiving lets the receiver wait on the server instead of on a timer.

## What

### Wire (`packages/core/src/browser-relay/wire.ts`)

- `relayUp`: `{ lease, seq, frames (1–8), hello? }` → `{ ack }` (the highest seq Redis stored).
- `relayDown`: `{ lease, ack }` → `{ lease, seq, frames, browser? }` (`browser` from 01, desktop
  only). An empty answer has `frames: []` and `seq` equal to the last batch delivered.
- `RelayWire` splits into an uplink half (queued, pending, sent) and a downlink half (received).
  Keep the rules: one unacknowledged batch per direction, and a retried request never repeats bytes.

### Redis (`apps/agent/shared/browser/relay.ts`)

- Split `exchangeScript` into `upScript` and `downScript`. `upScript` keeps the sequence-gap and
  congestion (8 batches) checks, `RPUSH`es the batch, then
  `PUBLISH crm:browser:<session>:relay:<lease>:wake:<opposite side>`. `downScript` pops the head
  if `ack` covers it and returns the new head.
- Keep keys, encryption and the 30 s `EXPIRE` as today.
- Wakeups: one shared subscriber connection per process (`browserRedis().duplicate()`, connected
  lazily) and an in-process `Map<channel, Set<waiter>>`. Subscribe when the first waiter for a
  channel arrives, unsubscribe when the last one leaves.
- `waitForDown(session, side, lease, ack, signal)`: run `downScript`. If it's empty, register a
  waiter, subscribe, and run `downScript` again (so a push between the two isn't missed). Then
  wait for a wake, `signal` (the request's), or 20 s, and run it once more. All in one function,
  with the clock, subscriber and Redis injected for tests.

### Routes (`apps/agent/agents/crm/agent/channels/browser.ts`)

- Desktop: `POST /eve/v1/browser/:sessionId/relay/up` and `…/relay/down`, with the same
  authorisation, lease takeover and `touchDesktopRelay` as today's `/relay`. Only call
  `touchDesktopRelay` (two Redis round trips) when the stored `updatedAt` is more than 5 s old,
  or the lease changed.
- Sandbox: `POST /eve/v1/browser-relay/:sessionId/up` and `…/down`, with the same bearer token and
  desktop freshness checks.
- Remove the old single-exchange routes in ticket 05, in the same change as the clients.
- `apps/api/src/services/Chats.ts` `proxiedSession`: allow `relay/up` and `relay/down`, and update
  `chats.test.ts`.

## Tests

- `relay.test.ts` against a test double of the Redis calls, or the local Redis in compose if the
  existing relay tests use it. Match what's there; don't mock modules. Cases:
  - Up then down delivers in order. A repeated up with the same seq is stored once.
  - A down with nothing queued waits, and answers as soon as an up on the other side publishes.
  - A down answers `frames: []` after 20 s (injected clock) and when the request aborts.
  - The race: an up published between the first `downScript` and the subscribe is still delivered.
  - Congestion and sequence gaps are refused as today.

## Done when

- The new routes pass the tests above. The old route still works until 05 removes it.
- `bun run check` passes.

## Comments

2026-11-30, resolved.

- Wire: `relayUp`, `relayUpAnswer`, `relayDown`, `relayDownAnswer`, a split `RelayWire`
  (`up`, `acknowledge`, `down`, `accept`, `sendable`, `backlog`) and every limit, in
  `packages/core/src/browser-relay/wire.ts`.
- Agent: `upScript` and `downScript`, `waitForDown`, `sharedSubscriptions` and `redisRelayStore` in
  `apps/agent/shared/browser/relay.ts`, plus an in-memory store with the same rules for tests
  (`relay-memory.ts`).
- Routes: `…/relay/up`, `…/relay/down`, `/eve/v1/browser-relay/:id/up` and `…/down`. A `hello`
  downlink isn't held. The desktop lease is rewritten at most every 5 s, and every 5 s while a
  desktop downlink is held. Congestion answers 429. The sandbox token is checked before the body
  is read. The old single-exchange routes are gone (404).
- Checked against the local Redis with the real scripts: dedupe, gap, pop, a wake 104 ms after a
  publish, a hold of 305 ms out of 300, congestion.
- Checked against the running eve dev server: the new routes answer 401 or 409 without
  credentials, and the old ones 404.
