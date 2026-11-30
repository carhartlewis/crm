# 0043: The browser relay sends on an uplink and waits on a long-poll downlink

**Status:** accepted (2026-11). Changes how the desktop relay in
[docs/browser-agent.md](../browser-agent.md) carries bytes. Its security model is unchanged.
Spec and measurements: `.scratch/browser-relay-scale/`.

## Context

The desktop relay carries the sandbox browser's TCP bytes through the person's own network. Both
ends polled one ordered exchange on a timer: the sandbox every 100 ms, always, and the desktop
every 100 ms while any socket was open (Chromium's keep-alives keep sockets open), else every
second. Every desktop poll also cost a better-auth session lookup, two Postgres queries and an
INFO log line in the API, and four Redis round trips in the agent.

Measured with the real clients and Redis (before → after, `HEAD` vs this change):

|                                                      | Before                                                | After                                       |
| ---------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------- |
| Idle, no connections: requests/s (desktop + sandbox) | 10.7                                                  | 0 started in 10 s (one per 20 s hold)       |
| Idle, one keep-alive connection: requests/s          | 18.4                                                  | 0.6                                         |
| Idle Redis commands/s for the session                | 64–112                                                | 0–8                                         |
| 5 MB download                                        | fails at ~4.2 MB (queue overflow closes every socket) | 0.4 s locally, 1.2 s with 40 ms per request |
| Small request through the relay, p50                 | 620 ms (860 ms at 40 ms per request)                  | 4 ms (261 ms at 40 ms per request)          |

Through the real eve channel on a dev machine, 25 idle seconds cost the desktop 3 requests and
the sandbox 2; a 5 MB download took 0.55 s (9 MB/s); small requests took 14–24 ms.

## Decision

- **Two directions per side.** `POST …/relay/up` (desktop, through the API) and
  `POST /eve/v1/browser-relay/<session>/up` (sandbox) store one batch and answer `{ ack }` at once.
  `…/down` returns the other side's next batch at once, or waits up to 20 s (`RELAY_HOLD_MS`) for
  one, then answers with no frames. Each side sends only when it has frames, one batch in flight,
  and repeats the downlink at once. Each direction keeps its own order and its own
  acknowledgement, so a retried request never repeats or loses bytes. The wire and every limit
  are in `@crm/core/browser-relay`.
- **Redis pub/sub wakes a waiting downlink.** The uplink script `PUBLISH`es on
  `crm:browser:<session>:relay:<lease>:wake:<side>` after it stores a batch. Each agent process
  keeps one subscriber connection and shares one subscription per channel among its waiters. A
  waiter reads, subscribes, then reads again, so a batch stored in between isn't missed. Frames
  stay encrypted in Redis and expire after 30 s, as before.
- **A new connection answers at once.** A downlink that says `hello` (a new wire) isn't held, so a
  send still waits only for the relay to register, and the sandbox proxy accepts connections at
  once.
- **The desktop stays fresh while it waits.** The agent rewrites the desktop's lease at most every
  5 s per request, and every 5 s while it holds a desktop downlink. "Connected within 15 s"
  (`RELAY_STALE_MS`) keeps its meaning.
- **Backpressure.** A socket stops reading when 128 frames wait for the uplink, and reads again at
  32. Before, a fast site filled the 256-frame queue and the relay closed every connection.
  A socket may hold two batches of unwritten bytes before it's closed as stuck.
- **Batches.** 32 frames of up to 16 KB per batch, 8 batches queued per side (4 MB at most per
  side and session in Redis). Measured against 8×8, 16×16, 32×16, 32×32 and 64×4 with 40 ms per
  request: 32×8 transfers as fast as 32×16 (≈5.6 MB/s) with half the queue.
- **The API keeps an allowed relay check for 30 s.** For `…/relay/up` and `…/relay/down` only, the
  API keeps the result of "visible chat, its session, its starter" in KV
  (`chat:relay-access:<user>:<workspace>:<chat>`) for 30 s, so a desktop poll costs no Postgres
  query in steady state. A refusal is never kept. The session itself is still checked on every
  request, so signing out stops the relay at once. Removing a member or deleting a chat stops
  their relay within 30 s. Successful relay requests aren't logged.
- **Relay lifetime follows the browser, as in T3 Code.** T3 Code keeps a thread's browser and its
  tunnels running while you're away from the thread, and closes them on an explicit close, thread
  deletion, a 30-minute idle reaper, or slot reclaim when the budget is full. Here, a desktop
  relay for a chat you left keeps running while the session's browser runs (the downlink answer's
  `browser`), so a background turn keeps your network. It stops when nothing uses it: no chat view
  has asked for it for 30 minutes, it has no open connection, and the browser has been gone for
  a minute. At the cap of eight, the idle relay a chat view asked for longest ago gives way.
  Window reload, window close, app quit and a refused request (sign-out, deleted chat) still stop
  relays at once.

## Consequences

- An idle relay costs about one request per 20 s per side, and a busy one about one request per
  batch. Neither has a fixed delay.
- Each agent process holds one extra Redis connection for subscriptions.
- A held downlink keeps a function instance busy for up to 20 s. With Fluid compute only active
  CPU is billed, but the instance's memory is billed while it holds.
- WebSockets were first deferred ([0044](0044-browser-relay-websockets-deferred.md)), then adopted with these routes as the fallback ([0045](0045-browser-relay-websockets.md)).
