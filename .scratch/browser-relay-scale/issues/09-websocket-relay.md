# WebSocket relay

Status: resolved
Blocked by: 08

## What

Implement the transport ADR 0044 chooses. Keep the `RelaySockets` and `RelayWire` frame model and
the destination checks (`resolveRelayTarget`). Only the carrier changes. Rough scope, to refine
once the ADR is written:

- The relay host (a new workspace under `apps/` with a `check-types` script and Turbo tasks, or a
  Durable Object), with tests in `bun:test`.
- A relay token: minted by the API after the full chat check (desktop) and by the agent at browser
  start (sandbox). Short-lived, bound to user, workspace, session and lease.
- Desktop and sandbox clients connect by WSS, reconnect with backoff, and keep the lease takeover.
- The desktop CSP `connect-src` (`apps/desktop/src/security.ts`) and its tests.
- Remove the long-poll routes, or keep them as a fallback, as the ADR decides.
- Update docs/browser-agent.md and measure again as in 06.

## Done when

- The native Chromium smoke test passes through the new path, with 06's measurements no worse.
- `bun run check` passes.

## Comments

2026-11-30: won't do for now, per ADR 0044. Reopen when a trigger in that ADR holds: relay requests
over a quarter of the agent's invocations or cost, relay Redis commands over a quarter of Redis
load, or sustained high-bandwidth use. The design then is `WS()` routes in the `crm` agent, Redis
pub/sub between instances, and the same lease, seq and ack wire.

2026-11-30, reopened and resolved: done, per [ADR 0045](../../../docs/adr/0045-browser-relay-websockets.md),
which supersedes 0044's decision to wait for a trigger.

- Agent: `WS /eve/v1/browser/:id/relay/ws` and `WS /eve/v1/browser-relay/:id/ws`
  (`channels/browser.ts`), served by `relaySocketServer` (`shared/browser/relay-socket.ts`): store
  `up`s with the 0043 script, push the other side's batches on the Redis wake one at a time, send
  a keepalive every 15 s that also renews the lease's Redis TTL, and check the lease every 5 s.
- API: `POST …/relay/ticket` (full relay check, single-use, 30 s) and
  `GET …/relay/ws?ticket=` (`http/relay-socket.ts`), which proxies to the agent as the caller and
  renews every 60 s.
- Clients: one shared link (`@crm/core/browser-relay/link`, copied into the sandbox) runs the
  socket and falls back to HTTP long polling for 5 minutes after two sockets fail to open.
- Dev: the HTTPS front sends `/api/*` WebSockets to the API, and Electron's main trusts system CAs.
- Found end to end: the lease's Redis keys expired on an idle socket after 30 s (no script ran),
  and the next batch hit a sequence gap. Keepalives now renew them (`RelayStore.keep`).
- Verified on the real path (HTTPS dev front → API → eve → Redis → sandbox proxy): connect
  10–53 ms; 5 MB in 476–596 ms; small requests 6–13 ms; 0 HTTP requests; the next request after
  a 60 s renewal 18–20 ms; with WebSockets blocked, fallback in 0.5 s and 5 MB in 0.75 s.
