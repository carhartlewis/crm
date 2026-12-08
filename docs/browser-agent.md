# Agent browser

The Comp AI agent's `browser` tool runs agent-browser 0.45.0 and Chromium inside its
Eve sandbox. Open **Browser** above the conversation to watch it. The pane shares
the artifact viewer's frame, divider, expand behavior and URL state (`?browser=true`).
Its tab strip, address bar and takeover control follow T3 Code's browser interaction.

The agent starts the browser on its first browser tool call, and the pane opens by itself
once per turn when the agent starts browsing. The page lays out at the pane's size: the
pane sends its size (`resize`) and the viewer session sets the viewport for every tab, as in
T3 Code's Fill viewport. Browser options set **Fit pane** or **Desktop (1280×800)** and a zoom
(50–200%); Fit lays the page out at the pane's size divided by the zoom, so zooming out in a
narrow pane keeps a site's desktop layout. Both are kept per device. The agent sees the page
at the same size. Chromium streams frames at CSS pixel size, so on a high-density screen the
worker replaces a page that has stopped changing with a screenshot at the device scale. The agent and the pane
each drive their own agent-browser session attached to the same Chromium, so each
keeps its own active tab. Switching tabs in the pane only changes what you watch;
the agent keeps working in its tab. The pane
follows the agent to another tab when you were on the tab it left, or when it closed the tab you
were on. In the desktop app, clicking the agent's tab follows the agent again.

The browser is shared: any tab, the agent's included, is yours to use, and nothing locks it.
When the agent lands on a sign-in page, its call waits there for you to sign in, and the pane
says **Waiting for you to sign in**. The agent's tab is kept
live (`tab keep live`) so it does not throttle while you watch another one.
Closing the pane only closes the viewer. Eve stops idle sandbox compute after its
configured timeout; a subsequent browser tool call restarts the bridge and browser.

## How the agent drives it

Each `browser` call runs up to ten agent-browser commands (`steps`) in order and stops at the
first that fails ([ADR 0052](adr/0052-browser-agent-steps-and-haiku.md)). When a call changes the
page, its answer ends with the page as it is now (`snapshot -c`, after the network goes quiet for
up to 1.5 s), so the agent acts on fresh refs without another call; a failure gives
agent-browser's own reason and the page. The tool's description is the whole browser guide.
`eve traces <conversation id>` shows how long each model step and browser call took, and
`apps/agent/agents/comp/evals/browser-sign-up.eval.ts` measures a sign-up form end to end.

## Cookie import

In the desktop app on macOS, the first time a chat's browser opens, a dialog asks to
import the cookies of the person's main browser: the installed Chromium browser (Chrome,
Arc, Brave, Edge, Vivaldi or Chromium) whose cookies changed last, in its last used
profile. It shows that browser's own app icon, says only cookies are imported and that
the person chooses the sites, then lists the sites (from host names only, nothing
decrypted) to choose from. The choice is kept per device: later chats' browsers import
the same sites without asking. **Not now** asks again next time, **Don't show again**
stops asking. In Browser options, **Import cookies** opens the dialog at any time and
**Import in every chat** turns the automatic import on or off.

The desktop main process does the import (`apps/desktop/src/browser-cookies.ts`): it
reads a copy of the browser's `Cookies` database, gets the cookie key from the Keychain
with `security find-generic-password` (macOS asks the person to allow it), decrypts the
`v10` values (PBKDF2 key, AES-128-CBC; from database version 24 without the 32-byte host
hash), drops expired and invalid cookies, and posts them to the chat browser's action
route with its own session. The renderer only learns the browser's name and how many
cookies were imported.

Where the desktop app cannot import (in a web browser, or with no supported browser), **Import cookies** takes a JSON array
from a cookie exporter, or a Playwright storage-state JSON file. The confirmation lists the cookie domains before importing.
Local storage from storage-state files is ignored. **Clear cookies**
removes cookies from this browser. It does not revoke sessions at the original website
or clear that website's other browser storage.

Imported cookie payloads are not sent as messages or model tool inputs. A file upload
is limited to 1 MB and any import to 10,000 cookies, validated on both client and server, encrypted
with AES-256-GCM while queued in Redis, and passed through a temporary mode-0600
file that is removed after import. Screenshots and command results also have
encrypted Redis storage and short TTLs. The browser profile stays in the isolated
sandbox. Cookie import can fail to recreate device-bound sessions, and some sites
require another login. Only the chat starter can access the browser viewer; its
sandbox also records the browser owner to prevent a different caller reusing the
profile after Redis expiry. Browser page content remains visible to the agent.

## Runtime setup

The prepared sandbox installs the pinned CLI, Chrome, Linux libraries and Bun.
Docker or Vercel Sandbox is required; just-bash cannot run Chromium. New templates
apply to new sandbox sessions; existing sessions keep their old template.

Set `BROWSER_BRIDGE_ORIGIN` in the agent environment to the agent's HTTPS origin
reachable from inside the sandbox. Docker Desktop defaults to
`http://host.docker.internal:2000`; Linux Docker requires a reachable host address.
Eve supplies the named mount path in production. Redis and `AGENT_PROXY_SECRET`
are the same as for the agent's other services.

The browser worker makes outbound authenticated requests to a custom Eve channel.
It publishes JPEG previews and accepts one command at a time. The client consumes
an authenticated event stream through the existing chat API proxy; no CDP endpoint
or sandbox port is exposed. Preview updates are roughly once a second, not video.
Streams reconnect after a minute to recheck API authorization. The browser bridge
credential expires after an hour; a later agent browser call creates a new bridge.
Queued commands expire and are not replayed after uncertain delivery. A timeout
should be inspected before retrying an action that could have side effects.

## How the pane shows the browser

**Web chats and older desktop builds** see the sandbox browser streamed
([ADR 0047](adr/0047-browser-stream-transport.md)): the worker reads agent-browser's stream and
sends binary JPEG frames over one WebSocket to the agent, which passes them to each pane's view
socket (through the API, with a ticket) one at a time: the next frame goes when the pane acks the
last. Frames paint to a canvas outside React, and each tab's last frame is kept so tab switches are
instant. Mouse, wheel, keys and text go straight to agent-browser. Before the agent clicks or
types, its cursor moves to the target in the pane.

**Desktop chats** show the browser natively ([ADR 0049](adr/0049-native-chat-browser.md)): each
tab is a real Chromium page in a hardened `<webview>`, hosted outside the router so switching
routes or tabs never reloads it, in a partition per member and workspace (sign-ins carry across
your chats in that workspace). The agent drives it with the same tools over CDP, carried by the
relay to the desktop. Everything in this doc works the same, with these differences:

- Pages browse from your machine through a network guard in the desktop app that refuses local,
  private and metadata addresses, the same rule as the relay.
- Import cookies copies your browser's cookies into the chat browser's partition; Clear cookies
  clears it, for every chat of yours in that workspace. Cookie JSON files are for web chats.
- Downloads, file uploads and permission prompts are refused.
- Fit pane zooms the page; Desktop lays it out at 1280×800 and scales it to the pane.

**What the agent is doing** shows over the page in both modes
([ADR 0065](adr/0065-the-pane-shows-what-the-agent-does.md)). The worker sends a start and an
end for each step the cursor doesn't explain (`{t: "activity"}`), the pane keeps only the latest
(`apps/web/src/lib/browser-activity.ts`), and `AgentActivity` in `@comp/ui` draws it on the tab
it is for:

- A chip at the top says what the step does, in the same words the chat uses for the call
  ("Capturing the whole page as evidence", "Opening example.com", "Switching to Users"). Steps
  close together share one chip, and a short wait shows none.
- A screenshot or capture plays like a screenshot tool: the page dims, a crosshair drags a
  clear selection open with the page's size beside it, the screen flashes, and a thumbnail of
  the page slides in at the bottom left with "Screenshot taken" or "Saved as evidence".
- A navigation shows a load bar at the top, a scroll a shade at the edge new content comes from,
  and a tab change dims the old page and reveals the new one once it has painted.
- The agent's cursor fades when the page moves away from it, and the tab strip marks the agent's
  tab with a dot.
- With reduced motion, the cues fade and nothing moves.

A capture is taken at 1440 px, and a full-page one first lets the page's scrolling panels grow,
so the page reflows for the shot. The pane holds it still instead (a view hold). In the sandbox
the worker keeps the frame from before the shot, drops your clicks and scrolls, and queues your
typing until the shot is done; then it sends a still of the page as it is again. In the desktop
app, main covers the tab with a still taken before the page widens, and removes it after; this
adds up to 150 ms to a shot in a narrow pane.

## Site compatibility and network routing

Chromium uses a profile scoped to this chat and
`--disable-blink-features=AutomationControlled`. Verified against the pinned CLI:
`navigator.webdriver` reports `false`. This changes one fingerprint; it does not
hide every automation signal, solve challenges, or promise access. Puppeteer
stealth packages cannot be attached directly to agent-browser's native CDP driver.
The user can take control when a site asks for interactive verification.

Electron uses **the user's network by default**. Opening a desktop chat starts its
relay automatically, and sending a message waits for the authenticated relay to
register before invoking the agent. No opt-in toggle or extra proxy setup is needed.
The viewer labels this **Your network**, or **Waiting for desktop** when disconnected.
Web-only chats use the sandbox's cloud network; `BROWSER_PROXY_URL` remains an
optional server-side proxy for those chats. It never overrides a desktop relay.

Chromium connects to a loopback SOCKS5 proxy inside its sandbox. Opaque TCP bytes
travel in batches through authenticated Eve routes and encrypted, short-lived Redis
queues to Electron's main process ([ADR 0045](adr/0045-browser-relay-websockets.md)).
Each end holds one WebSocket to the agent. It sends a batch when it has bytes, the agent stores
it and acknowledges it, and the agent pushes the other side's batches as soon as they're stored
(Redis pub/sub), one at a time until each is acknowledged. A keepalive every 15 seconds keeps an
idle relay's state alive. Batches leave Redis only once acknowledged, so a socket that drops, or
ends at the host's time limit, reconnects and loses or repeats nothing. A sandbox worker that
starts again asks the desktop for a new lease, so the two never resume each other's old sequences. If WebSockets can't open
(a proxy blocks them), the relay falls back to HTTP long polling
([ADR 0043](adr/0043-browser-relay-long-poll.md)) for five minutes, then tries again. A batch holds up to 32 frames of 16 KB, and Redis queues up to 8 batches per side.
A socket stops reading while 128 frames wait to be sent, and reads again at 32. Electron resolves
website DNS and opens the outbound socket. HTTPS remains encrypted between
Chromium and the website; the relay does not install certificates or intercept TLS.
QUIC and non-proxied WebRTC UDP are disabled, and Chromium's implicit loopback
proxy bypass is removed. Both relay endpoints make outbound requests, so the
user does not need to expose a port or change their router.

The desktop's socket presents a single-use ticket (30 seconds) that it gets from the API with
its session. The API checks the chat starter and the exact Eve session first, then proxies the
socket to the agent with the proxy secret, so the agent still accepts only the API. The API ends
each desktop socket after a minute and the desktop takes a new ticket, so signing out, removing
a member or deleting the chat stops the relay within a minute. Over the HTTP fallback the API
checks the session on every request and keeps an allowed chat check for 30 seconds. Successful
relay requests aren't logged. The sandbox
uses its existing scoped browser token. The preload accepts only chat
and session identifiers; it cannot supply a relay URL. Main validates the app's
top-level sender and constructs the endpoint at the configured app origin, using
Electron's authenticated session. Public destinations on valid TCP ports (1–65535), including sites on 8080 or 8443,
are supported. DNS results are checked and pinned before connecting; local,
private, link-local, metadata and reserved addresses are refused. Connections,
message sizes, queues and idle lifetimes are bounded.

A desktop session never silently falls back to cloud egress. Its network choice
survives in the sandbox's owner file. When the desktop disconnects, browser network
requests fail until it reconnects. An open chat retries the relay automatically;
reopening a chat also reconnects it. Changing desktop connections closes old TCP
streams, so an interrupted page may need reload. As in T3 Code, a relay follows the
chat's browser rather than the open view. It keeps running after you navigate to another
chat while that chat's browser runs, so a background turn keeps using your network. It stops
once nothing uses it: no open chat view for 30 minutes, no open connection, and the browser
gone for a minute. Up to eight run per app instance; at the cap, the idle relay that was
opened longest ago gives way. Relays also close on window reload, window close, app exit
or rejected authentication (sign-out, a deleted chat). Existing sockets expire after 30
idle seconds. Relay batching is suitable for research and ordinary websites, not a
low-latency media or VPN transport. Device egress changes the exit IP but does not
guarantee that a site will accept automation.

## Validation

`bun run check` covers formatting, lint, typechecking, unit tests and builds.
Browser-specific tests cover cookie normalization and limits, allowed viewer
commands, encrypted transport integrity, and chat/session access restrictions.
A native Chromium smoke check also exercised frames, tabs, cookie import/clear
and takeover refusing an agent command. Relay tests cover duplicate delivery,
sequence gaps, congestion, long-poll wakeups (including a batch stored between the read and
the subscribe), backpressure, destination filtering, DNS pinning, TCP byte preservation,
relay lifetime and socket cleanup. The relay's before and after measurements are in
ADR 0043. A native Chromium smoke test loaded an HTTPS page through the full
SOCKS5 → Redis → device connector path, including a deliberately lost response.
`apps/agent/scripts/browser-perf.ts` measures the pane against a sandbox worker (before and
after in ADR 0047). `apps/desktop/scripts/cdp-relay-check.ts` drives the native browser's CDP relay
with real agent-browser, and `apps/desktop/scripts/native-smoke.ts` checks the hardened webview and
network guard in Electron (ADR 0049).
A deployed end-to-end check still needs
a reachable bridge origin and a running Eve sandbox.

References: [agent-browser introduction](https://agent-browser.dev/introduction),
[Eve integration](https://agent-browser.dev/eve),
[proxy configuration](https://agent-browser.dev/proxy),
[T3 Code preview UI](https://github.com/pingdotgg/t3code/tree/main/apps/web/src/components/preview).

## Browser permissions

Auto and Bypass run browser calls without per-action tool approval. The agent
judges intent and existing user authorization from the conversation and page
context, and asks only when authorization or necessary information is missing.
Manual asks before interactions; Plan refuses changes. Ownership, takeover,
private-network blocking and credential isolation apply in every mode.

This follows T3 Code's separation of browser capability checks from agent/provider
approval decisions: its [preview tools](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/mcp/toolkits/preview/tools.ts)
annotate interactions as potentially destructive, while its
[handlers](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/mcp/toolkits/preview/handlers.ts)
check caller capabilities without adding a per-click human approval gate.
