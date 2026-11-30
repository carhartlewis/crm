# ADR 0043 and browser docs

Status: resolved
Blocked by: 05

## What

- `docs/adr/0043-browser-relay-long-poll.md`: split uplink and long-poll downlink, Redis pub/sub
  wakeups, the 20 s hold, and the 30 s relay access cache (03) and what it means for revocation.
  Cover the relay lifecycle (01), and the alternatives: fixed polling, backoff only, WebSockets
  (deferred to ticket 08). Add it to `docs/adr/README.md`.
- `docs/browser-agent.md`, Site compatibility and network routing: replace "Ordered, acknowledged
  batches" with the uplink and downlink description. Change "The API checks the chat starter and
  exact Eve session on every desktop exchange" to say the access check is cached for 30 s while
  the session is checked on every request. Rewrite "Relays continue while navigating to another
  chat (up to eight…)" with the 01 rules, and add the tuned limits from 06.
- `AGENTS.md`: no change, unless 03 or 04 adds a rule agents must follow (for example "relay paths
  skip the HTTP logger").

## Comments

2026-11-30, resolved: `docs/adr/0043-browser-relay-long-poll.md`, `docs/adr/README.md`,
`docs/browser-agent.md` (transport, the 30 s access check, relay lifetime, limits, tests), and
one `AGENTS.md` rule (never add a timer poll to the relay; limits in `@crm/core/browser-relay`).
