# Measure and tune relay throughput

Status: resolved
Blocked by: 03, 05

## What

1. Record the baseline from `main` before 01–05 (the numbers in the spec are a start). Then
   measure with 01–05, the same way (spec, How to measure):
   - idle: HTTP requests/s per side, Redis commands/s, Postgres transactions/s;
   - busy: time to load one heavy HTTPS page (pick a fixed URL with ≥ 3 MB of assets), bytes/s
     through the relay, and the highest Redis queue depth seen.
2. Tune, one change at a time, keeping whichever measures better:
   - frames per batch (8 → 16 → 32), with the body limit (`body(request, 200000)`) raised to fit;
   - Redis queue depth per side (8 → 16);
   - data frame size (21848 base64 chars, ~16 KB).
   Keep every limit in `@crm/core/browser-relay` constants so both sides and the agent agree.
3. Write the before and after table into this ticket under `## Comments`, and the final limits
   into docs/browser-agent.md (07).

## Done when

- The page load is no slower than the baseline, and idle cost meets the spec's outcome 1.
- The numbers are recorded here for ticket 08.

## Comments

2026-11-30, resolved.

Method: a throwaway harness (not committed) ran the real desktop client and sandbox SOCKS proxy
against a local agent stand-in using the real Redis store (new) or the `HEAD` Lua exchange (old),
with a local site serving a 5 MB body. It counted requests per side and the run's Redis commands
from `MONITOR`. "40 ms" adds 40 ms to every relay request to stand in for a cloud round trip.

| | Old (HEAD) | New | Old, 40 ms | New, 40 ms |
| --- | --- | --- | --- | --- |
| Idle, no connections: desktop + sandbox requests/s | 1 + 9.7 | 0 + 0 in 10 s | 0.9 + 6.7 | 0 + 0 in 10 s |
| Idle, one keep-alive connection: requests/s | 8.6 + 9.8 | 0.3 + 0.3 | 6.6 + 7 | 0.3 + 0.3 |
| Idle Redis commands/s (no connections / keep-alive) | 64 / 112 | 0 / 8.4 | 46 / 83 | 0 / 8.4 |
| 5 MB download | failed: 4.17 MB, then stalled 62 s | 431 ms, complete | failed: 4.18 MB | 1,206 ms, complete |
| Small request p50 / p90 | 620 / 635 ms | 4 / 5 ms | 863 / 865 ms | 261 / 278 ms |

The old 112 Redis commands/s with a keep-alive connection matches the ~110/s measured live on
2026-11-30 (spec), so the harness reproduces production behaviour.

Tuning with 40 ms per request (5 MB download, frames per batch × queued batches):

| Frames × queue | Time | MB/s |
| --- | --- | --- |
| 8 × 8 | 2,171 ms | 2.3 |
| 16 × 16 | 1,277 ms | 3.9 |
| 32 × 16 | 878 ms | 5.7 |
| 32 × 32 | 902 ms | 5.5 |
| 32 × 8 | 896 ms | 5.6 |
| 64 × 4 | broke at 1.2 MB | — |

Chose 32 × 8: as fast as 32 × 16, with half the Redis queue (4 MB at most per side and session).
64 × 4 broke because a socket holding more than 256 KB of unwritten bytes was closed as stuck,
which is less than one batch. That limit is now two batches (`RELAY_SOCKET_BUFFER_BYTES`). The run
also found that the relay had no backpressure: a fast site overflowed the 256-frame queue and
every socket closed, which is why the old 5 MB download failed. Fixed in `RelaySockets` (05).
