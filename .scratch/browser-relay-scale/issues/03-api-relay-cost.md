# No Postgres query or INFO log per desktop poll

Status: resolved

## Why

Each desktop exchange goes through `AgentProxyRoutes` (`apps/api/src/http/routes.ts`). That means
a better-auth session lookup (Redis), then `Chats.forward` → `visibleChat`, which runs two
Postgres queries (`store.role`, chat load) before the agent hop. Every response is logged at INFO
by Effect's HTTP logger. Even after 04–05, a busy browser sends one uplink request per batch.

## What

- In `Chats.forward`, for `/eve/v1/browser/:id/relay` paths only (relay, and the
  `relay/up`/`relay/down` paths from 04), keep the result of the access check in KV for 30 s. The
  check is: visible chat, session match, `createdById === actor.id`. Key it
  `chat:relay-access:<userId>:<workspaceId>:<chatId>`, store the chat's `sessionId`, and always
  set a TTL. Only cache allowed results: a refusal is never cached, so a fix takes effect at once.
- Keep `auth.session` on every request, so signing out or revoking a session cuts the relay at once.
- Don't cache `stream`, `action` or session paths.
- Disable the HTTP logger for relay requests with `HttpMiddleware.withLoggerDisabled`
  (`effect/http/HttpMiddleware`), inside the proxy handler, only when the path is a relay path.
  Keep logging failures (non-2xx) at INFO as today.

## Tests (`apps/api/src/services/chats.test.ts`, `createMemoryKv` with an injected clock)

- Two relay forwards within 30 s run the store's role and chat reads once. After 30 s they run again.
- A refused relay forward is not cached: grant access, and the next call succeeds.
- `stream`, `action` and session paths still check on every call.
- Bob (not the starter) is refused even when Alice's access is cached.

## Done when

- Postgres `xact_commit` doesn't rise with relay traffic in steady state (see spec).
- Successful `/relay` requests no longer appear in the API log.
- The 30 s window is written in docs/browser-agent.md (ticket 07).
- `bun run check` passes.

## Comments

2026-11-30, resolved.

- `Chats.forward` keeps `{ sessionId, workspaceId }` under
  `chat:relay-access:<user>:<workspace>:<chat>` for 30 s after an allowed relay check, and only
  for `/eve/v1/browser/:id/relay/{up,down}` (`isRelayPath`). A cached hit forwards with the cached
  workspace, and the path's session must still match.
- `routes.ts` `quietRelay` disables the HTTP logger for relay responses under 400. Failures
  still log.
- Tests (`chats.test.ts`): two relay forwards within 30 s read the store once and read it again
  after 30 s; a different session in the path is refused; `stream` checks every time; a refused
  check isn't kept; Bob is refused while Alice's check is cached.
