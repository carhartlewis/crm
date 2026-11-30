# 0044: The browser relay stays on long polling; WebSockets wait for a trigger

**Status:** superseded by [0045](0045-browser-relay-websockets.md) (2026-11), which moves the relay to WebSockets now. Follows [0043](0043-browser-relay-long-poll.md).

## Context

The relay's original problem was fixed polling. [0043](0043-browser-relay-long-poll.md) replaced it
with an uplink and a long-poll downlink, which brought idle cost to about one request per 20 s per
side and made busy traffic about one request per batch. The question was whether to go further and
carry frames over WebSockets, and where they would run.

What changed since the spec was written:

- eve 1.5.0 has `WS()` channel routes (Nitro/crossws hooks), so the agent can accept WebSockets
  itself (`node_modules/eve/docs/channels/custom.mdx`, WebSocket routes).
- Vercel Functions support WebSockets, generally available since 2026-10-20, on Fluid compute.
  A connection is pinned to one instance, any new connection can land on any instance, and every
  connection closes at the function's maximum duration (300 s by default, 800 s at most, 1,800 s in
  beta). State and fan-out between instances have to go through an external store such as Redis.

So a separate relay host (a Cloudflare Durable Object, a long-running Bun service) is no longer
needed. A WebSocket relay could live in the `crm` agent.

## Options

|            | Long polling (0043)                                                      | WebSockets in the eve agent                                                                                                                                                                                              | Durable Object or Bun service                           |
| ---------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| Idle cost  | 1 request / 20 s / side                                                  | 1 open connection / side; memory billed while open; reconnect every ≤ 800 s                                                                                                                                              | Same as eve, plus a new deploy target                   |
| Busy cost  | 1 request + 1 Redis script per batch per side                            | 1 message per batch, still published through Redis, because the desktop and the sandbox connect to different instances                                                                                                   | No Redis on the data path                               |
| Latency    | Measured p50 261 ms with 40 ms per request; about one round trip per hop | Saves request setup per batch; same number of hops                                                                                                                                                                       | Same as eve                                             |
| Throughput | Measured 4–12 MB/s                                                       | Likely higher under load                                                                                                                                                                                                 | Likely higher                                           |
| Work       | Done                                                                     | WebSocket proxying in the API (the desktop reaches the agent only through `/api/chats/<id>/agent/*`), reconnects at the duration limit, acknowledgement over a socket, desktop and sandbox clients, dev parity in Docker | All of the eve column, plus a new host, secrets and CSP |

## Decision

Stay on long polling. 0043 fixed the cost of an idle browser, which was the problem we set out to
fix. A WebSocket relay would still route every batch through Redis, because the two ends land on
different instances. It would add reconnects at the duration limit and WebSocket proxying through
the API, for a gain only under sustained heavy traffic. That isn't how the relay is used (research
and ordinary sites, docs/browser-agent.md).

Move to WebSockets in the eve agent (`WS()` routes, Redis pub/sub between instances, the same
lease, seq and ack wire) when any of these holds in production:

- relay requests are more than a quarter of the agent's function invocations or cost;
- the relay's Redis commands are more than a quarter of Redis load;
- people need the relay for media or other sustained high-bandwidth use.

Measure these from the agent's request logs and Redis `INFO commandstats` (`EVAL` on
`crm:browser:*:relay:*`). The benchmark method is in `.scratch/browser-relay-scale/issues/06`.

## Consequences

- No new host, deploy target or CSP origin.
- Ticket 09 (WebSocket relay) is closed as won't-do. It reopens when a trigger above holds.
