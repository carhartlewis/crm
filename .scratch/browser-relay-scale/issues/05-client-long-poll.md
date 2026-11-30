# Desktop and sandbox: split uplink and downlink loops

Status: resolved
Blocked by: 01, 02, 04

## What

Both clients (`apps/desktop/src/browser-relay.ts`, `apps/agent/shared/browser/relay-proxy.ts`)
run two loops instead of one:

- **Downlink:** `POST …/down` with the current `ack` again and again. Each answer's frames go to
  `receive`, and the next request starts at once. Request timeout 30 s (over the 20 s hold). On
  failure, wait 1 s and retry. Keep the 15 s give-up rule and the 401/403/404 stop on the desktop,
  and the 409 lease switch on the sandbox.
- **Uplink:** idle until `wire.push` queues a frame, then `POST …/up` the next batch (one in
  flight), and repeat while frames remain. No timer. On `relay congestion`, wait for the next
  downlink answer from the other side or 250 ms, whichever is first, then retry the same batch.
- The first uplink, or a downlink when there's nothing to send, carries `hello` until the first
  answer, so a restarted desktop still takes over the lease.
- `ready` (desktop) resolves on the first successful downlink answer, so a send still waits for
  the relay to register.
- The desktop lifecycle (01) reads `browser` from downlink answers.
- Remove the backoff from 02 (no polling remains), and the old single-exchange routes and
  `exchangeScript` from 04.

## Tests

Update `browser-relay.test.ts` and `relay-proxy.test.ts` with injected request functions:

- An idle relay makes one downlink request per hold and no uplink requests.
- Bytes written to a local socket go out on the uplink without waiting for a downlink answer.
- A lost uplink response is retried without duplicating bytes. A lost downlink response is
  redelivered.
- TCP byte order is kept across many batches in both directions.

## Done when

- The native Chromium smoke test (docs/browser-agent.md) loads an HTTPS page through the full
  path, including a deliberately lost response.
- Idle: about one request per 20 s per side (spec, How to measure).
- `bun run check` passes.

## Comments

2026-11-30, resolved. Both clients run a downlink loop and an event-driven uplink loop. They retry
congestion after 250 ms and other failures after 1 s, and keep the 15 s give-up rule, the desktop's
401/403/404 stop and the sandbox's lease switch on 409. Added backpressure (found by 06):
`RelaySockets` pauses a socket at 128 waiting frames and resumes it at 32 after an acknowledged
uplink.

End to end through the real eve channel (`eve dev --agent crm`), the real desktop client, the real
sandbox SOCKS proxy and the local Redis: the desktop registered in 142 ms and the proxy connected
in 11 ms. A 5 MB download completed in 556 ms (9 MB/s). 10 small requests took 14–39 ms. 25 idle
seconds cost 3 desktop requests and 2 sandbox requests. `browser` was reported once a view existed.
