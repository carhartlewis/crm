# Stop relays for closed chats with no browser

Status: resolved

## Why

`apps/desktop/src/main.ts` stops a relay only on window reload, window close, app quit, or when a
9th relay evicts an idle one. The agent's desktop route (`channels/browser.ts`,
`POST /eve/v1/browser/:sessionId/relay`) answers 200 whether or not the session has a browser.
So every chat you open and then leave keeps a relay polling (up to eight).

The relay has to start before the browser exists: sending a message waits for it, and the sandbox
refuses to start device networking until the desktop has registered. So "stop when there's no
browser" alone would break the first turn.

## What

- **Agent:** the desktop relay response adds `browser: boolean`, which is true while
  `browserRegistration(session)` exists. Add it as an optional field of the response only, in
  `@crm/core/browser-relay`, not of the packet the desktop sends.
- **Desktop main:** each `startBrowserRelay(chatId, sessionId)` call records `wantedAt = now` on
  an existing relay (the renderer already calls it every 5 s while the chat view is mounted, and
  on every send). `startBrowserRelay` returns the time the browser was last seen. Main stops a
  relay, the same way eviction does, when all of these hold:
  - `now - wantedAt > 30 s` (no chat view is open on it),
  - no sockets are open or opening (`idle()`),
  - the last response with `browser: true` was more than 60 s ago, or none has been seen.
- Keep the existing stops (reload, close, quit, 401/403/404, 15 s of failures) and the cap of 8.

## Tests (`apps/desktop/src/browser-relay.test.ts`, injected clock and request)

- A relay whose chat stops calling, with no sockets and `browser: false`, stops after 30 s.
- A relay with `browser: true` keeps running when its chat is closed, and stops 60 s after
  responses switch to `browser: false`.
- A relay with an open socket never stops for being unwanted.
- A heartbeat restarts the 30 s window.

## Done when

- Leaving a chat with no browser stops its relay requests within ~30 s.
- A background turn in a chat you left keeps browsing through your network.
- `bun run check` passes.

## Comments

2026-11-30, resolved:

- The 30 s "unwanted" window became 30 minutes after checking T3 Code. Its hidden agent tabs
  outlive the view, and an idle reaper closes them after 30 minutes (spec, Decisions). With long
  polling (05) an idle relay costs about one request per 20 s, so keeping it is cheap, and a
  background turn that starts a browser after you leave the chat still gets your network.
- "The browser is running" is read from the browser's view (rewritten by the worker at least every
  2 s, 30 s TTL) rather than the registration, which lingers for an hour after the sandbox stops.
  A view that fails to parse counts as no view, so it never breaks the relay.
- Not done: `startBrowserRelay` returning the browser's last-seen time. Nothing reads it.
- The rule is `relayUnused` in `apps/desktop/src/browser-relay.ts`. Main sweeps relays every minute
  (`sweepBrowserRelays` in `main.ts`), and slot reclaim at the cap picks the idle relay with the
  oldest heartbeat.
- Tests: `apps/desktop/src/browser-relay.test.ts` covers the relayUnused cases, a refused relay
  stopping, and `browserSeenAt`.
