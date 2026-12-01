# Direct input and pushed commands

Status: done
Blocked by: 05

## What

- **Pane input on the view socket:** pointer down, up and move, wheel and keys as
  agent-browser's `input_mouse` / `input_keyboard` messages, in page CSS pixels. Moves are
  coalesced to one per animation frame, and wheel deltas are summed per frame. Press and release
  flush pending moves first. Typing goes through a hidden textarea (IME and paste), as T3 does.
- **Worker:** checks control (`userMay` rules: the agent's tab needs Take control), then forwards
  input to agent-browser's stream socket, which dispatches without waiting. No `agent-browser`
  process per click. Hover moves that queue up are merged (newest wins); a reversed wheel direction
  is not.
- **Commands pushed, not polled:** tab, navigate, back, forward, reload, cookies, control and the
  agent's own commands reach the worker on its stream socket (from 05) as they're queued; results
  come back on it. `sendBrowserCommand` waits on a Redis pub/sub reply instead of 250 ms polls. The
  bridge's poll loop goes away.
- Keep a single long-lived agent-browser connection per session in the worker where the CLI
  allows it; otherwise keep the CLI only for agent commands.

## Tests

- Input coalescing (moves per frame, wheel sums, press flushes) as pure functions.
- The worker's control check for input.
- A pushed command round trip over a memory pub/sub.

## Done when

- 01 rerun: click-to-paint under ~150 ms, and agent action to paint without the 180 + 250 ms
  polls.

## Comments

Done. Pane input goes over the view socket to agent-browser `input_mouse`/`input_keyboard`; text one char per `char` (multi-char inserts nothing, probed). Click-to-paint 511 → 24 ms median.
