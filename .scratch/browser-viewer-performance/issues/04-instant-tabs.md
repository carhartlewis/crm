# Instant tab switching

Status: done
Blocked by: 03

## What

- **Pane:** keep each tab's last frame (`Map<tabId, ImageBitmap>`, closed when the tab closes or
  the pane unmounts). On a tab click, mark the tab active at once (optimistic, rolled back if the
  command fails), paint its cached frame, and send the command.
- **Worker:** on a viewer tab switch, don't clear `image`. Take a still of the new active tab
  (`takeStill`) and publish it at once.
- A tab with no cached frame shows the last frame dimmed with the loading state, not a blank pane.

## Tests

- The cache: set, get, close on removal; an optimistic switch rolled back on failure.

## Done when

- 01's tab switch time is the time to paint a cached bitmap (a frame or two). The live frame
  follows within one round trip.

## Comments

Done. Last frame per tab kept in `lib/browser-stream.ts`; tab switch 340 → 54 ms median.
