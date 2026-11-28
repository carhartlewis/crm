# 0036: Narrow windows move the title controls to the rail

**Status:** accepted (2026-11). Supersedes the "keeps that much clear on both sides" part of
[0035](0035-sidebar-closes-to-an-icon-rail.md) for windows narrower than 72rem.

## Context

Beside the icon rail, the page header leads with the sidebar toggle, search, back and forward
(130 px). The page keeps that much clear on both sides so the title and the content share one
column. In a window about 850 px wide, the rail and those two margins left the content less than
480 px: record tables dropped to their narrow layout (Views and Table options on their own rows,
a horizontal scrollbar), and most of the window was empty.

## Decision

- **Below 72rem (1152 px) of window width, the rail holds the sidebar toggle and search**, stacked
  above Ask CRM, each named in its tooltip. Back and forward have no buttons there; ⌘[ and ⌘]
  still work.
- **The page header then has no leading controls**, so the page keeps only its own 2rem padding,
  and the title and content still share one column.
- At 72rem and wider, nothing changes from 0035. With the header's controls, the content column
  (window − 56 px rail − 2 × 162 px padding) reaches the 42rem narrow point at about 66rem. 72rem
  keeps room above that, so the column is about 770 px when the controls come back.
- The switch is one flag in the sidebar context (`railControls`, from `useIsNarrowWindow` in
  `@crm/ui/hooks/use-mobile`). Record sheets open from the page title's x through
  `--workspace-page-start`, which follows the same flag.

## Consequences

- In a narrow window with the rail, the content is about 260 px wider: an 850 px window gets about
  730 px, which keeps record tables in their wide layout.
- The toggle and search move between the header and the rail when the window crosses 72rem.
- Back and forward are keyboard-only in narrow windows.
