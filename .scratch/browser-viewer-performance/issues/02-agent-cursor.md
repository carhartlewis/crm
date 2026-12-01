# Agent cursor

Status: done

## Why

You can't see what the agent is about to do. T3 shows a pointer that moves to the target, then
ripples on the click.

## What

- **Worker (`apps/agent/shared/browser/worker.ts`):** for agent `click`, `dblclick`, `hover`,
  `fill`, `type`, `check`, `uncheck`, `select`, `drag`, `focus`, `scrollintoview`, and `mouse`
  with coordinates:
  1. Resolve the point. For a ref, `get box @ref` gives the centre, after
     `scrollintoview` (as T3 does). For `mouse`, use its coordinates.
  2. Set `pointer = { phase: "move", x, y, sequence }` in page CSS pixels and publish the view at
     once (wake the bridge loop).
  3. Wait 160 ms (`AGENT_CURSOR_LEAD_MS`), then for clicks set `phase: "click"`, publish, wait
     40 ms, and run the command.
  - Skip the lead when nobody watches: no viewer stream connected, and workflow sessions.
- **View (`@crm/core/browser` `browserView`):** add `pointer` (optional, bounded numbers, phase
  enum, sequence).
- **Pane (`browser-viewer.tsx`):** an `AgentCursor` positioned in the frame's coordinates (the
  same mapping clicks use), moved with `transform: translate3d(...)` and a 150 ms transition using
  the `ease-out` token. A keyed ripple on `click`, and a fade to low opacity after 700 ms without
  a new pointer. Under reduced motion, no movement: it appears at the point, opacity only. A
  Carbon pointer icon (`@carbon/icons/es/...`, per AGENTS.md), monochrome.
- When the person has control, the cursor stays hidden.

## Tests

- Worker: a pure function that maps a command and a box to a pointer event, and the lead and skip
  rules (injected clock).
- Pane: the coordinate mapping (frame fit and letterboxing) as a pure function; the ripple keyed
  by sequence.

## Done when

- In the pane, the cursor slides to each element the agent clicks or types into before it
  happens, and ripples on clicks.
- `bun run check` passes.

## Comments

Done. Worker sends `pointer` before pointer commands (160 ms lead, +40 ms click) while a pane watches; `AgentCursor` in `@crm/ui`. Native panes send `watching`. Measured: pointer lands 242 ms before the agent's click paints.
