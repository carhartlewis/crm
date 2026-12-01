# Adaptive frames

Status: done
Blocked by: 05

## What

- The pane sets `config.maxFps` 30 on the stream. While the person scrolls or drags, it lowers
  quality through a lower cap, if agent-browser's quality setting stays daemon-wide. After 200 ms
  without input or frames, it asks for a sharp still (`takeStill`, at device scale).
- Frames match the pane: the viewport the pane already sets, and the device scale for stills.
- The pane pauses frames when it's hidden (tab in the background, pane collapsed): `maxFps` 0,
  and the cursor and state keep flowing.

## Done when

- 01 rerun: scrolling stays smooth on a heavy page, the settled page is sharp, and a hidden pane
  costs no frames.

## Comments

Done. maxFps 0 while hidden; still after scrolling settles. Quality is daemon-wide in agent-browser, so only fps adapts.
