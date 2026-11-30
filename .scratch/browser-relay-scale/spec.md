# Browser relay: stop polling, scale with traffic

Context: [docs/browser-agent.md](../../docs/browser-agent.md) (Site compatibility and network
routing). Decision records to write: ADR 0043 (long-poll transport, ticket 07) and ADR 0044
(WebSocket transport, ticket 08).

## Problem

The desktop relay carries the sandbox browser's TCP bytes through the user's network by HTTP
polling. Both ends poll on fixed timers, whether or not bytes move:

| Side | Where | Cadence |
| --- | --- | --- |
| Desktop → API → agent `POST /eve/v1/browser/:id/relay` | `apps/desktop/src/browser-relay.ts:98` | 100 ms while any socket is open (Chromium keep-alives keep them open), else 1 s |
| Sandbox → agent `POST /eve/v1/browser-relay/:id` | `apps/agent/shared/browser/relay-proxy.ts:151` | 100 ms, always |

Every desktop poll also costs, in the API, a better-auth session lookup (Redis) and two Postgres
queries (`store.role`, chat load in `Chats.forward`), then an agent hop that does
`GET desktop` + `EVAL` + `GET desktop` + `SET desktop` in Redis. Every response is logged at INFO.

Measured on 2026-11-30 (one browser, desktop side idle at 1 s, `redis-cli MONITOR` for 5 s):
~110 Redis commands/s, ~10 relay `EVAL`s/s, ~7 Postgres transactions/s. While browsing, the API
log shows the desktop side at ~9 requests/s on top.

Per active browser that is ~20–30 HTTP requests/s, ~100–150 Redis commands/s and up to ~20
Postgres queries/s. At 100 concurrent browsers: 2–3k req/s, 10–15k Redis ops/s and ~2k Postgres
queries/s of pure overhead, plus millions of function invocations a day where the agent runs
per request (`apps/agent/.vercel`).

Two leaks make it worse:

1. A desktop relay keeps running after you leave its chat. `main.ts` stops relays only on window
   reload, window close, app quit, or when a 9th relay evicts an idle one. The agent's desktop
   route never says the browser is gone, so up to eight relays poll forever at 1 s.
2. The sandbox side never slows down: 10 requests/s for the life of the browser worker.

Throughput is also capped: one batch in flight per direction, at most 8 frames × ~16 KB, with a
100 ms sleep between exchanges, so ~1 MB/s and 100–200 ms added per round trip.

## Outcome

1. An idle browser costs about one request per 20 s per side, not 10–20 per second.
2. A busy browser's request rate follows its traffic, not a timer, and adds no fixed 100 ms delay.
3. A desktop poll costs no Postgres query in the steady state, and is not logged at INFO.
4. No relay keeps running for a chat that is closed and has no live browser.
5. Page loads through the relay are at least as fast as today (measured, ticket 06).
6. A decision, with numbers, on moving the relay to WebSockets (ticket 08), and the move itself
   if the decision is yes (ticket 09).

## Non-goals

- Changing the security model: the API still checks the chat starter and exact session, the
  sandbox still uses its scoped browser token, Redis still holds only encrypted frames, and the
  desktop still resolves DNS and refuses private addresses.
- Cloud egress fallback. A desktop session still never falls back silently.
- Backwards compatibility with old desktop builds. Packaging and auto-update are not set up, so
  the desktop, agent and sandbox source ship together. The sandbox gets `relay-proxy.ts` written
  at browser start (`runtime.ts`), so a new browser always runs the matching code.

## Design

### Phase 1: quick wins (tickets 01–03, independent)

- **Lifecycle (01).** The renderer's 5 s `startBrowserRelay` call becomes a heartbeat. The agent's
  desktop downlink answer says whether the session's browser is running (its view was written in
  the last 30 s). Main stops a relay when no chat view has wanted it for 30 minutes, it has no
  sockets, and the browser has been gone for 60 s. Background turns in a chat you left keep their
  relay while the browser lives. This follows T3 Code's policy (see Decisions).
- **Backoff (02).** Empty exchanges back off on both sides (100 ms → 250 ms → 500 ms → 1 s → 2 s),
  and any frame in either direction resets to 100 ms. This is the stopgap until 04–05 land.
- **API cost (03).** For `/eve/v1/browser/:id/relay` only, cache the chat access check for 30 s in
  KV, keyed by user, workspace and chat. Keep the session lookup on every request, so signing out
  cuts the relay at once. Disable the HTTP logger for relay paths.

### Phase 2: long-poll transport (tickets 04–05, ADR 0043)

Split each side's single ordered exchange into two independent streams:

- **Uplink** `POST …/relay/up`: `{ lease, seq, frames }`. The agent appends to Redis (the existing
  sequence and congestion rules) and answers at once with `{ ack }` (the highest seq stored).
  The client sends only when it has queued frames, one batch in flight, with no timer.
- **Downlink** `POST …/relay/down`: `{ lease, ack }`. The agent pops what the client acknowledged
  and returns the next batch at once. If there is none, it waits up to 20 s for one, then answers
  `{ frames: [] }`. The client repeats at once.

Waking a waiting downlink uses Redis pub/sub: one shared subscriber per agent process, and an
in-process map of waiters keyed by channel `crm:browser:<session>:relay:<lease>:wake:<side>`.
The uplink script `PUBLISH`es after `RPUSH`. A waiter checks the queue, subscribes, then checks
again, so a push between the two isn't missed. 20 s matches the Electric shapes, which already
hold for 20 s through the API, so the proxy and the Bun server already allow it.

An idle browser then makes one downlink request per 20 s per side and no uplink requests. A busy
one makes one uplink request per batch it sends, plus one downlink per batch it receives.

### Phase 3: measure and tune (ticket 06)

Before and after numbers for: idle request and Redis rates, a busy page load (time to load, bytes
per second), and the Redis queue depth. Then tune frames per batch, the body limit, and queue depth.

### Phase 4: WebSockets (tickets 08–09, ADR 0044)

When this spec was written, a WebSocket relay seemed to need a host of its own. Ticket 08 found
that eve 1.5.0 has `WS()` routes and Vercel Functions support WebSockets (GA 2026-10-20). Ticket 08 compares
options, such as a Cloudflare Durable Object per browser session (hibernating WebSockets from both
the desktop and the sandbox), a long-running Bun service, or staying on long polling. It uses
the numbers from 06 and writes ADR 0044. Ticket 09 implements the chosen option, and is closed
as won't-do if the ADR says stay.

## Tickets

| # | Ticket | Blocked by |
| --- | --- | --- |
| 01 | [Stop relays for closed chats with no browser](issues/01-relay-lifecycle.md) | — |
| 02 | [Back off empty exchanges on both sides](issues/02-idle-backoff.md) | — |
| 03 | [No Postgres query or INFO log per desktop poll](issues/03-api-relay-cost.md) | — |
| 04 | [Agent: uplink and long-poll downlink routes](issues/04-agent-long-poll.md) | — |
| 05 | [Desktop and sandbox: split uplink and downlink loops](issues/05-client-long-poll.md) | 01, 02, 04 |
| 06 | [Measure and tune relay throughput](issues/06-measure-and-tune.md) | 03, 05 |
| 07 | [ADR 0043 and browser docs](issues/07-adr-and-docs.md) | 05 |
| 08 | [Decide on a WebSocket relay (ADR 0044)](issues/08-websocket-decision.md) | 06 |
| 09 | [WebSocket relay](issues/09-websocket-relay.md) | 08 |

## Decisions (confirmed 2026-11-30)

- **30 s access cache (03).** Confirmed. Removing a member from a workspace, or deleting a chat,
  stops that member's relay within 30 s instead of at once. Signing out still stops it at once.
- **Relays for chats you left (01).** Checked against T3 Code (pingdotgg/t3code). Its preview tabs
  belong to the thread, not the view: `ServerBrowser.ts` keys tabs by `(threadId, tabId)`, and
  `ElectronBrowserHost` keeps every active thread's webview mounted for the app's lifetime, so
  leaving a thread only hides its surface. Tabs end on an explicit close, thread deletion
  (`preview.cleanup`), a 30-minute idle reaper for hidden agent tabs (`AGENT_TAB_IDLE_MS`), slot
  reclaim when the budget is full (`freeIdleAgentSlot`, longest idle first), or shutdown. Its
  network tunnels live as long as the auth session. So relays here follow the browser: they keep
  running while the chat's browser runs, end 30 minutes after the last chat view asked for them
  once the browser has been gone for 60 s and no connection is open, and at the cap of eight the
  idle relay that was wanted longest ago gives way.
- **20 s hold (04).** Confirmed. Same as Electric's.

## Result

All tickets are resolved. The relay runs over WebSockets with long polling as the fallback
(ADR 0045, ticket 09), which supersedes ADR 0044's decision to wait. Numbers are in ADR 0043,
ADR 0045 and ticket 06.

## How to measure

- Redis: `docker exec crm-redis-1 redis-cli MONITOR` for 5 s, then count commands by name and by
  key with the run and lease ids normalised.
- Postgres: `xact_commit` from `pg_stat_database` for `crm`, 5 s apart.
- Requests: count `/relay` lines in the API log per second (after 03, temporarily turn the logger
  back on, or count in the desktop and sandbox clients).
- Page load: the native Chromium smoke test in docs/browser-agent.md, timing one heavy HTTPS page
  through the full SOCKS5 → Redis → desktop path.
