# 0049: The desktop app shows a chat's browser natively in a `<webview>`

**Status:** accepted (2026-11). Amends the Electron checklist in AGENTS.md ("no `webview`").
Amended by [0050](0050-native-browser-looks-like-chrome.md): debuggers attach only while the agent
works, and the agent can't read the page while the person has control. Amended by
[0058](0058-evidence-captures-and-browser-sign-ins.md): an owner or admin can save a site's cookies
from a partition as a browser sign-in for scheduled captures; main sends them to the API.
Superseded in part by [0065](0065-the-pane-shows-what-the-agent-does.md): picking the agent's
tab follows the agent again, a followed tab fades in from half opacity, and a still covers the
shown webview while a shot widens it.

## Context

Even with the stream of ADR 0047, the sandbox browser is pictures of a page: text selection,
native scrolling, popups and IME are approximations, and every frame crosses the sandbox, the
agent and the API. T3 Code shows its agent's browser as a real Chromium page in the desktop app
(`<webview>` per tab, hosted at the app root; `CdpRelay` in main answering the agent's CDP). For
chats open in our desktop app the browser already uses the person's network through the relay
(ADR 0045), so the page can simply live on their machine.

## Decision

- **`<webview>`, as T3 does,** not `WebContentsView`: the page is a DOM element, so menus,
  popovers and sheets draw over it with no overlay rule, and layout follows CSS. The main window
  sets `webviewTag: true`; `will-attach-webview` refuses any webview that isn't in the app window,
  on the app origin, in a partition main set up, and hardens the rest (`hardenWebview` in
  `security.ts`): no preload, no Node, sandboxed, context isolation, web security, no nested
  webviews, no background throttling. Popups become tabs of the same chat; nothing opens a window.
- **Host.** `NativeBrowserHost` is its own React root outside the router (`main.tsx`), loaded only
  where the bridge has `nativeBrowser`, so route and tab changes never reload a page. Tabs render
  in a fixed order (Electron destroys a moved webview's page). The pane renders an empty slot
  (`NativePage`); placement is written outside React (`lib/native-browser.ts`): the shown tab over
  the slot, the agent's tab behind the app at opacity 0.01 so it keeps compositing, others parked
  at −100000. Fit pane zooms with `setZoomFactor`; Desktop lays out at 1280×800 and scales.
- **Partition:** `persist:crm-browser-<hash>` per member and workspace (`browserPartition`), so
  sign-ins carry across that member's chats in that workspace and nowhere else. Cookie import goes
  straight into the partition (`session.cookies.set`); Clear cookies clears it.
- **Network guard.** Every partition proxies through a loopback SOCKS5 server in main
  (`native-browser/guard.ts`) that resolves each destination with `resolveRelayTarget` and dials
  the checked address: no private, loopback, link-local or metadata addresses, no DNS rebinding,
  even for `<-loopback>`. WebRTC is limited to proxied UDP. Permissions and downloads are denied.
- **The agent's path.** The desktop's relay says `native: true`; the agent records it on the
  desktop lease and starts the worker with `CRM_BROWSER_NATIVE=1`. The worker serves a loopback CDP
  endpoint that agent-browser `connect`s to; each CDP WebSocket is one relay stream to
  `native-cdp.crm.invalid:9222`, one message per line, which the desktop never resolves: it opens an
  in-memory stream to `cdpConnection` (`native-browser/cdp.ts`). That answers `Browser.getVersion`
  and the `Target.*` methods itself with flat sessions mapped to the chat's tabs, passes page
  methods to each webview's `webContents.debugger`, and refuses `Browser.close`, browser contexts,
  downloads, file inputs, cookie dumps and device emulation. The agent's tools are unchanged.
- **Control.** The worker sends who has the browser on a second stream (port 9223); while the
  person has control, main refuses the agent's input, navigation and tab changes with "The user has
  control". The pane can't change this: only the worker's commands do. The person's message hands
  it back as before.
- **Which browser a chat uses.** Native when the chat is open in a desktop build with the bridge;
  the sandbox browser (streamed, ADR 0047) for web chats and older desktop builds. Cookies don't
  move between them.

## Consequences

- What a prompt-injected page can reach on the person's machine: a sandboxed, isolated Chromium
  renderer in its own partition, behind the same destination rule as the relay. It can't reach
  local or private addresses, Node, the app's origin, other partitions, files or downloads.
- The relay stays: it carries the native browser's CDP, and the SOCKS path for sandbox browsers.
- Main owns the tab list; the agent opens tabs over CDP and the person through the bridge, and a
  tab the web app doesn't mount within 10 s fails.
- Measured end to end (`apps/agent/scripts/native-e2e.ts`: agent-browser 0.45 → worker CDP endpoint →
  sandbox relay proxy → agent relay routes → desktop relay in Electron → hardened `<webview>`):
  connect 210 ms, agent click round trip 17 ms median (the sandbox browser's action round trip
  was 261 ms before ADR 0047), screenshot 53 ms, new tab 130 ms; the person's click paints in two
  frames (34 ms median at 60 Hz) with nothing crossing the network; a tab switch is a placement
  change painted in two frames (33 ms), never a reload. While the person has control the agent's
  click is refused and snapshots still work; a loopback address fails with
  `ERR_SOCKS_CONNECTION_FAILED`.
- The agent's tab must stay composited: an off-window webview gets no frames, so agent-browser's
  waits stall (1 s per click) and screenshots never return. Hence the "working" placement.
- Electron 45 throws from `getWebContentsId()` until the page's first `dom-ready`, even after
  `did-attach`; the host registers on `dom-ready`.
- `apps/web/scripts/native-host-check.ts` renders the app's `NativeBrowserHost` and `NativePage` in
  Electron with a fake bridge and checks mounting, registration, placement over the slot (by screen
  pixel), menus over the page, and that tab switches and closing the pane never reload a page.
- Verified: `apps/desktop/scripts/cdp-relay-check.ts` drives `cdpConnection` with real
  agent-browser (connect, open, snapshot, click, fill, refused click while the person has control,
  screenshot, new tab); `scripts/native-smoke.ts` runs Electron with a hardened webview loading a
  public page through the guard, refusing a loopback address (`ERR_SOCKS_CONNECTION_FAILED`) and a
  `file:` navigation, with no Node in the page and a Chrome user agent.
