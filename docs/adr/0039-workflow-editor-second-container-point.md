# 0039: The workflow editor has a second container point

**Status:** accepted (2026-11). Adds to the one-point rule in `AGENTS.md` ("Narrow layouts … at
one point: 42rem") for the workflow editor only. See [0038](0038-workflows.md).

## Context

The workflow editor (`/workflows/<id>`) puts the `workflows` agent's chat beside the canvas, as
comp-neo does. comp-neo switches at a 1023 px viewport query. The CRM switches on the container,
not the viewport, because the sidebar takes part of the window, and it has one point: 42rem.

At 42rem (672 px) the chat and the canvas do not fit side by side. The chat needs at least 320 px
(448 px by default). Two step cards side by side need 640 px (300 px each and a 40 px gap). With the
pane rail, that is about 60rem before the canvas has any margin. Between 42rem and that width the
editor would show a chat too narrow to read beside a canvas too narrow for one layer.

## Decision

- **The editor reads its own container width** (a `ResizeObserver` through
  `useSyncExternalStore`, not the viewport) and has two points:
  - **64rem (1024 px) and wider:** the chat and the workflow pane are side by side, with the
    resizable chat rail.
  - **Below 64rem:** the editor shows `Tabs` (Chat / Workflow), with the open tab in the URL
    (`?pane=`, nuqs). Each tab gets the full width, and the canvas stacks (one node per row,
    `WorkflowCanvas` `stacked`).
  - **Below 42rem:** the shared rule applies as on every page. The step detail panel becomes a
    bottom `Sheet` (`h-4/5`), and `wide-only` / `narrow-only` switch.
- **Only the editor has the 64rem point.** Other pages keep the one 42rem point. A new point on
  another page needs its own ADR.
- The same switch rules apply: what leaves goes at once, and what arrives fades in only while the
  page reflows (`data-reflowing`).

## Consequences

- A laptop window with the wide sidebar shows the chat and the canvas together. A narrower window
  shows one of them at a time, and the tab is linkable.
- The editor's layout changes twice as the window narrows, not once. Both changes come from the
  container, so opening or closing the sidebar can cross them.
