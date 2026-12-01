# 0050: The native chat browser looks like Chrome to the sites it visits

**Status:** accepted (2026-12). Amends [0049](0049-native-chat-browser.md): while the person has
control the agent can no longer read the page, and a tab's debugger is attached only while the
agent works in it.

## Context

Sites behind Cloudflare failed members in the native browser with Turnstile error 600010, even when
the person clicked the challenge themselves (Rippling's sign-in). Measured in a hardened webview
(`apps/desktop/scripts/native-fingerprint.ts`), the browser differed from the Chrome it claims to be:

- The user agent carried the app's name (`CompAI/0.1.0`): the stripping missed Electron's spelling.
- No request carried `Sec-CH-UA` client hints, while `navigator.userAgentData` reported them.
  Chromium sends them only through an embedder delegate Electron doesn't implement; a Chrome user
  agent without hints is what a spoofed one looks like.
- Every permission query answered "denied", including those Chrome grants every site
  (clipboard-write, sensors, background sync).
- Every tab had the agent's debugger attached from the moment it mounted, with `Runtime.enable`
  on. With it, each `console` call serializes its arguments for the debugger and runs the page's
  getters, a known check for automation. Turnstile ran inside an inspected page even when the
  person was the one answering it.

## Decision

- **User agent:** Chrome's tokens only: whatever follows `(KHTML, like Gecko)` other than
  `Chrome/…`, `Mobile` and `Safari/…` is dropped (`browserUserAgent`), so no app name can leak.
- **Client hints:** main adds them to every secure request in a browser partition
  (`native-browser/client-hints.ts`): `Sec-CH-UA` (the GREASE brand and Chromium, ordered as
  Chromium orders them), `-Mobile` and `-Platform` always; the high-entropy ones only to an origin
  that asked in `Accept-CH` on a page load. The values are the page's own `userAgentData`.
- **Permissions:** the six Chrome grants without asking (`clipboard-sanitized-write`,
  `background-sync`, `background-fetch`, `sensors`, `payment-handler`, `screen-wake-lock`) are
  granted for checks and requests; everything else stays denied. Electron can't answer "prompt".
- **Debugger only while the agent works** (`native-browser/debugger.ts`): setup commands
  (`*.enable`, lifecycle events) are recorded and answered, not sent, so agent-browser connecting
  touches no page. The first command that reads or acts on a tab attaches its debugger and replays
  the setup. `Runtime.enable` and `Debugger.enable` never reach a page; agent-browser evaluates in
  the default context and resolves nodes by backend id, so it doesn't need them.
- **Control:** when the person takes control, every tab of the chat detaches its debugger, and the
  agent's page commands are refused with "The user has control" (setup commands are still
  answered, so a reconnecting driver connects). Its next command after the handback reattaches.
  The agent's driver disconnecting also detaches the tabs it used.

## Consequences

- A page the person browses, or a challenge they answer, runs in a Chromium with no debugger, a
  Chrome user agent, matching client hints and Chrome's default permissions.
- The agent loses `console` and `errors` output in native tabs (they came from `Runtime.enable`),
  and can't snapshot while the person has control.
- Still not Chrome, and not fixable without injecting script into pages: `window.chrome` is an
  empty object (Chrome has `app`, `csi`, `loadTimes`), the brands have no "Google Chrome" (as in
  any Chromium build), every other permission says "denied" rather than "prompt", and requests go
  over TCP through the guard, so never HTTP/3.
- Interactive challenges ("Verify you are human") still need the person: the agent hands over
  control, as before. Nothing here answers a challenge for them.
- `scripts/native-fingerprint.ts` checks all of this in Electron: the page's signals, that request
  hints match the page, the Turnstile demo with and without the agent attached, and any `--url`.
  `scripts/cdp-relay-check.ts` runs real agent-browser through `lazyDebugger` and checks that
  `Runtime.enable` never reaches the page, the debugger detaches on control, and reattaches after.
