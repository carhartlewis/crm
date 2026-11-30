# CDP bridge for the agent

Status: open
Blocked by: 08

## What

- **Sandbox (worker):** a loopback CDP endpoint (`/json/version` and a WebSocket) that
  agent-browser joins with `connect ws://127.0.0.1:<port>/devtools/browser/<id>`. The worker
  carries CDP messages over the relay link (ADR 0045) as a new frame type, ordered and
  acknowledged like TCP bytes. The agent's tools are unchanged.
- **Desktop (main):** receives CDP, attaches `webContents.debugger` for the chat's tabs, and
  answers the browser-level methods itself (`Target.getTargets`, `Target.attachToTarget`,
  `Target.setAutoAttach`, `Browser.getVersion`, …), mapping sessions to tabs, as T3's
  `apps/desktop/src/preview/CdpRelay.ts` does. It refuses `Browser.close`, new browser contexts,
  file and download paths, and anything outside the chat's tabs.
- **Control:** while the person has control, main refuses agent `Input.*`, `Page.navigate` and
  script evaluation that changes the page, with the "The user has control" error. The hand-back
  on a message (`hooks/browser-control.ts`) clears it.
- **Focus emulation** (`Emulation.setFocusEmulationEnabled`) for tabs the agent drives while
  hidden, so they keep rendering, as T3 does.

## Tests

- The CDP proxy in the worker: framing, ordering and reconnect over a memory link.
- Main's browser-level method table and refusals, with a fake debugger.
- An end-to-end run in Electron: agent-browser `snapshot -i` and `click @e1` against a local page
  in a native view, over the relay.

## Done when

- The agent browses in the native view with its usual commands, and takeover holds.
