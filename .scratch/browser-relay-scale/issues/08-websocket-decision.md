# Decide on a WebSocket relay (ADR 0044)

Status: resolved
Type: research
Blocked by: 06

## Question

Is it worth moving the relay from long polling to WebSockets, and where would it run?

## Constraints

- The agent's routes are eve channel routes (`defineChannel`, `Request` → `Response`), with no
  upgrade hook. Check the installed `node_modules/eve/docs` and CHANGELOG again in case that has
  changed.
- Vercel functions can't accept inbound WebSockets, and `apps/agent` deploys to Vercel.
- Both ends must connect outbound (the desktop from the user's network, the sandbox from Docker or
  Vercel Sandbox), and neither may expose a port.
- Authorisation stays the same: the API checks the chat starter and session for the desktop, and
  the sandbox uses its scoped browser token. Frames stay opaque, and are encrypted at rest if stored.

## Options to compare

1. Stay on long polling (04–05), with 06's numbers.
2. A Cloudflare Durable Object per browser session: both sides connect by WSS, with hibernation.
   The API mints a short-lived, session-bound relay token for the desktop, and the agent mints one
   for the sandbox. No Redis on the data path.
3. A long-running Bun relay service (Fly, Railway or similar), with Redis pub/sub between
   instances, or sticky routing by session.
4. Anything eve or Vercel offers by then for long-lived connections.

For each: idle cost, cost per GB relayed, latency per round trip, throughput, operational load
(a new deploy target, secrets, the desktop CSP `connect-src`), and failure behaviour (reconnect,
takeover, lease).

## Answer

Write ADR 0044 with the choice and the numbers. If the choice is option 1, close ticket 09 as
won't-do and say why.

## Answer

Superseded the same day by ADR 0045 (WebSockets now, long polling as the fallback); see ticket 09.

2026-11-30: stay on long polling, and move to WebSockets in the eve agent when a stated trigger
holds. See `docs/adr/0044-browser-relay-websockets-deferred.md`.

Two constraints above were wrong by the time of this research:

- eve 1.5.0 has `WS()` channel routes (`node_modules/eve/docs/channels/custom.mdx`, WebSocket routes).
- Vercel Functions support WebSockets, generally available since 2026-10-20, on Fluid compute.
  Connections are pinned to one instance and close at the function's maximum duration (300–800 s,
  1,800 s in beta), and state between instances goes through Redis.

So no separate host is needed. But a WebSocket relay would still route every batch through
Redis, because the desktop and the sandbox land on different instances. It would add WebSocket
proxying through the API and reconnects at the duration limit. 0043 already brought idle cost
to about one request per 20 s per side.
