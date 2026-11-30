# Native mode parity

Status: open
Blocked by: 02, 09, 10

## What

- **Cursor:** pointer events from the agent (02) drawn over the native view's slot, mapped
  through its bounds and zoom.
- **Control states and hand-back:** Take control, Return to agent, and a message handing it back,
  shown and enforced in native mode.
- **Tabs:** names, the agent's tab, new and close, from main's view list.
- **Sign-ins:** import from Chrome into the partition (`browser-cookies.ts`, via
  `session.cookies.set`), Clear cookies, the "Import in every chat" preference.
- **Browser options:** zoom and Fit pane / Desktop size, through `webContents.setZoomFactor` and
  the view bounds.
- **Network label:** `device`, and no relay started for native chats.

## Done when

- Everything in docs/browser-agent.md behaves the same in native mode, or the doc says what
  differs.
