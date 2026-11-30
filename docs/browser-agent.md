# Agent browser

The CRM agent's `browser` tool runs agent-browser 0.45.0 and Chromium inside its
Eve sandbox. Open **Browser** above the conversation to watch it. The pane shares
the artifact viewer's frame, divider, expand behavior and URL state (`?browser=true`).
Its tab strip, address bar and takeover control follow T3 Code's browser interaction.

The agent starts the browser on its first browser tool call. **Take control** takes
effect after the current command finishes. While the user owns the browser, agent
commands are refused. Click a field in the preview, enter text in the protected
text input and choose **Type**; **Tab**, **Enter** and scroll controls operate the
remote page. **Return to agent** allows agent commands again. Closing the pane
only closes the viewer. Eve stops idle sandbox compute after its configured timeout;
a subsequent browser tool call restarts the bridge and browser.

## Cookie import

Take control and choose **Import cookies**. Select a JSON array from a cookie
exporter, or a Playwright storage-state JSON file. The confirmation lists the
cookie domains before importing. Local storage from storage-state files is ignored.
**Clear cookies** removes cookies from this browser. It does not revoke sessions
at the original website or clear that website's other browser storage.

Imported cookie payloads are not sent as messages or model tool inputs. The upload
is limited to 1 MB / 500 cookies, validated on both client and server, encrypted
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

Chromium connects to a loopback SOCKS5 proxy inside its sandbox. Ordered,
acknowledged batches carry opaque TCP bytes through authenticated Eve routes and
encrypted, short-lived Redis queues to Electron's main process. Electron resolves
website DNS and opens the outbound socket. HTTPS remains encrypted between
Chromium and the website; the relay does not install certificates or intercept TLS.
QUIC and non-proxied WebRTC UDP are disabled, and Chromium's implicit loopback
proxy bypass is removed. Both relay endpoints make outbound requests, so the
user does not need to expose a port or change their router.

The API checks the chat starter and exact Eve session on every desktop exchange.
The sandbox uses its existing scoped browser token. The preload accepts only chat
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
streams, so an interrupted page may need reload. Relays continue while navigating
to another chat (up to eight per app instance), and close on window reload, window
close, app exit or rejected authentication. Existing sockets expire after 30 idle
seconds. Relay batching is suitable for research and ordinary websites, not a
low-latency media or VPN transport. Device egress changes the exit IP but does not
guarantee that a site will accept automation.

## Validation

`bun run check` covers formatting, lint, typechecking, unit tests and builds.
Browser-specific tests cover cookie normalization and limits, allowed viewer
commands, encrypted transport integrity, and chat/session access restrictions.
A native Chromium smoke check also exercised frames, tabs, cookie import/clear
and takeover refusing an agent command. Relay tests cover duplicate delivery,
sequence gaps, destination filtering, DNS pinning, TCP byte preservation and socket
cleanup. A native Chromium smoke test loaded an HTTPS page through the full
SOCKS5 → Redis → device connector path, including a deliberately lost response.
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
