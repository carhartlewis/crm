# Baseline: click-to-paint, fps, tab switch, Redis load

Status: open

## What

Measure the pane as it is, with Playwright (AGENTS.md: "Use Playwright for cold entry, warm
navigation…"), against a local test page in the sandbox browser.

- **Click-to-paint:** the time from a pointer press in the pane to the first painted frame that
  shows its effect. The test page changes colour on click; read the canvas or `<img>` pixel.
- **Frame rate:** painted frames per second while the page animates (CSS animation) and while
  scrolling.
- **Tab switch:** the time from clicking a tab to the first frame of that tab.
- **Agent action to paint:** the time from `browser click @e1` to the frame that shows it.
- **Load:** Redis commands per second and agent requests per second for one open pane, idle and
  busy (the `redis-cli MONITOR` method from `.scratch/browser-relay-scale`).

Record the numbers in this ticket under `## Comments`, with the commit and how to rerun them.
Keep the Playwright script under `apps/web` tests (not ad-hoc), so 12 can rerun it.

## Done when

- The table is recorded, and the script runs from a Turbo task.
