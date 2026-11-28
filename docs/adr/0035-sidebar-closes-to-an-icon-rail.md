# 0035: The sidebar closes to an icon rail

**Status:** accepted (2026-11). Partly superseded by [0036](0036-narrow-windows-move-title-controls-to-the-rail.md): below 72rem the rail holds the toggle and search.

## Context

Closing the sidebar hid it. The toggle, search, back and forward then moved into the page
header, and the page jumped to the window's left edge. Hiding the sidebar to give a page more
width (a chat, or the coming workflow editor) also hid New chat and the pinned pages, and the
macOS traffic lights sat over the page.

## Decision

- **On desktop the sidebar is wide or closed, and closed is a 56px icon rail** on every page: New
  chat, the pinned pages (settings' pages inside settings), Connections and the workspace logo,
  each named in a tooltip or peek. Only phone widths (`useIsMobile`) hide the sidebar, in a sheet.
- **One surface, wide or closed.** The sidebar and the page share the page's colour, with a
  hairline between them; the page is no longer an inset card. It stays 8px down so its title row
  sits on the traffic lights' line. The rail starts under that line, and its top hairline
  continues the page header's line across the window, with the traffic lights above it.
- **Beside the rail, the page header leads with the toggle, search, back and forward**, placed in
  the page's padding. The page keeps that much clear on both sides (`--page-leading`), so the title
  and the content share one column and the content keeps even margins.
- **One choice for every page.** Wide or closed is kept in the `sidebar_state` cookie and holds on
  every page: close it on a chat and it stays closed on Contacts and Companies. No page opens or
  closes the sidebar by itself. (A first version closed it on chat pages with a separate
  cookie; members found the sidebar changing as they moved between pages.)
- **The edge works from both states.** Dragging past the minimum closes to the rail; dragging out
  from the rail, or clicking the edge, widens it.
- **The rail is the same width on every platform.** Earlier versions widened it on macOS for the
  traffic lights (a heavy grey column that crowded them), then moved the page under a title row
  in the sidebar's colour (more chrome than the problem needed). One colour solves both: nothing
  frames the traffic lights, so nothing looks clipped.
- The rail does not reorder pinned pages: the order saves through the chat nav, which only the
  wide sidebar shows.

## Consequences

- The page's left edge, the toggle and the traffic lights stay in one place on every page.
- The rail always takes 56 px, and beside it the page's columns lose 130 px on each side; a person who wants the full window narrows it below the phone
  width.
- Pinned chats, folders and recents have no icons, so the rail leaves them out; ⌘B shows them.

**Amended (2026-11-28):** the workflow editor is the one exception to "one choice for every page". It needs the whole width, so its sidebar is the rail (`SidebarProvider focus`). The toggle and ⌘B still open the sidebar there, for that page only; they do not change the saved choice.
