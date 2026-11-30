# 0045: The browser relay runs over WebSockets, with long polling as the fallback

**Status:** accepted (2026-11). Supersedes the decision in
[0044](0044-browser-relay-websockets-deferred.md) to stay on long polling. Keeps the wire, the
Redis store, the access rules and the limits of [0043](0043-browser-relay-long-poll.md).

## Context

0043 replaced fixed polling with an uplink and a 20 s long-poll downlink. 0044 found that eve 1.5.0
has `WS()` channel routes and that Vercel Functions support WebSockets (generally available since
2026-10-20), so a WebSocket relay needs no new host. It still chose to wait for a load trigger.
We chose to follow the usual practice for a bidirectional byte stream now: a socket per end,
pushed delivery, and HTTP only as the fallback.

## Decision

- **One WebSocket per end, the same wire.** The desktop and the sandbox proxy each hold one socket
  to the agent: `WS /eve/v1/browser/<session>/relay/ws` (desktop, through the API) and
  `WS /eve/v1/browser-relay/<session>/ws` (sandbox, with its scoped token). Messages are the 0043
  packets with a `t` tag: an end sends `up` batches and `down` acknowledgements, and the agent sends
  `ack`, `congested`, `down` batches and `lease` (`relayClientMessage`, `relayServerMessage` in
  `@crm/core/browser-relay`).
- **Redis stays the store; the agent pushes.** An `up` is stored with the 0043 script and
  acknowledged. Each socket subscribes to the other side's wake channel and pushes the next stored
  batch as soon as it arrives, one at a time: the next goes when the end acknowledges it. Nothing
  leaves Redis before it's acknowledged. The two ends usually land on different instances, and
  sockets end at the platform's time limit, so a reconnect, wherever it lands, resends the
  unacknowledged batch and acks from where it was, and nothing is lost or repeated.
- **Keepalives.** Every 15 s the agent sends an empty `down` on each socket. It keeps the lease's
  Redis keys from expiring (an idle socket runs no script, and their 30 s TTL would otherwise lapse
  and leave a sequence gap), re-runs the push in case a wake was missed, and tells the desktop
  whether the browser runs. An end that hears nothing for 45 s reconnects. The lease is checked
  every 5 s: the desktop's check keeps it fresh, the sandbox's notices a desktop that reconnected
  (`lease`, close 4409).
- **Desktop sockets use a ticket.** A WebSocket can't carry the app's cookie through the dev front
  or most proxies. The desktop asks `POST …/relay/ticket` with its session, the API runs the full
  relay check (visible chat, its session, its starter) and returns a single-use ticket that expires
  in 30 s. The socket presents it as `?ticket=`, and the API redeems it and proxies the socket to the
  agent with the proxy secret and the caller's headers, as for any agent request. The agent still
  accepts only the API. The API ends each desktop socket after 60 s (close 4000), and the desktop
  takes a new ticket at once, so access is checked at least once a minute and sign-out stops the
  relay within a minute.
- **Long polling is the fallback.** When two sockets in a row fail to open (a proxy that blocks
  WebSockets, a host without them), the link uses the 0043 HTTP routes for 5 minutes, then tries a
  socket again. One shared link (`@crm/core/browser-relay/link`, copied into the sandbox) runs both
  transports for both ends.
- **A restarted sandbox gets a new lease.** The lease is the desktop's, and a sandbox worker that
  starts again (the agent restarts the browser after it was idle) takes the current one from its
  environment with a fresh wire. Its counters start at zero while the lease's sequences in Redis
  don't, so every exchange was refused as out of order and Chromium's connections were reset (seen
  2026-11-30). Now a fresh sandbox wire (`hello`) on a lease that already carried traffic isn't
  admitted. It asks for a rotation, and the desktop's next answer carries `rotate`. The desktop
  closes its old streams and says hello on a new lease, and the sandbox follows the usual lease
  change. Recovery takes about two seconds (`sandboxMayUse`, `RelayStore.rotate`).
- **Close codes.** 4401 unauthorized and 4404 gone stop the desktop's relay. 4409 conflict and 4000
  renew reconnect.
- **Dev.** The web dev server's HTTPS front sends `/api/*` WebSockets straight to the API. Electron's
  main process trusts the system's certificates as well as Node's (`setDefaultCACertificates`), as
  Chromium does, which covers mkcert's certificate in dev.

## Measurements

Through the real path on a dev machine (HTTPS dev front → API → eve agent → Redis → sandbox SOCKS
proxy), with tickets written in the API's format:

|                                   | Long polling (0043, eve directly) | WebSockets (this ADR, full path)    |
| --------------------------------- | --------------------------------- | ----------------------------------- |
| Connect                           | 142 ms                            | 10–53 ms                            |
| 5 MB download                     | 556 ms                            | 476–596 ms                          |
| Small request                     | 14–39 ms                          | 6–13 ms                             |
| HTTP requests during the transfer | about 1 per batch per side        | 0                                   |
| After a 60 s renewal              | n/a                               | next request 18–20 ms               |
| WebSockets blocked                | n/a                               | falls back in 0.5 s; 5 MB in 0.75 s |

A batch from the sandbox reached the desktop's socket 6 ms after it was sent.

## Consequences

- An idle relay costs one keepalive per 15 s per socket and one ticket per minute for the desktop,
  instead of a request per 20 s hold per side. A busy one costs one message per batch.
- Each agent process holds one Redis subscriber connection (as in 0043). Each socket keeps a
  function instance's memory billed while open (Fluid compute), shared among the sockets it holds.
- A relay socket reconnects at least every 60 s (the API) and at the agent's time limit. Neither
  loses data.
- The HTTP routes stay, as the fallback.
