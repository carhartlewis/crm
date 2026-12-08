# 0058: Evidence captures are made by trusted code, and scheduled captures use stored browser sign-ins

**Status:** accepted (2026-12). Amends [0049](0049-native-chat-browser.md): "Cookies don't move
between them" and the rule that authentication state never leaves the person's partition. Amends
[0052](0052-browser-agent-steps-and-haiku.md): the browser tool gets a `capture` step. Spec:
`.scratch/browser-evidence/spec.md`. Amended by [0061](0061-agent-judges-captured-pages.md): the
agent, not fixed rules in the API, judges what a scheduled capture's page shows. Superseded in
part by [0065](0065-the-pane-shows-what-the-agent-does.md): the person's view is held still, not
only kept the same size, while a shot widens or grows the page.

## Context

A member who asks the agent to "go to Google Workspace and get a list of users" wants evidence,
not only an answer. Today the agent's `screenshot` step saves a bare PNG in its sandbox, and
`add_evidence_proof` takes only a text summary. The PNG has no time, no URL and no hash, and the
agent made it, so nothing proves where it came from.

Evidence also recurs: each evidence item has a `frequency`. The member wants Comp AI to offer to
collect it again on that schedule, and to tell them when a sign-in has expired.

Sign-ins live in the member's desktop partition (0049). A scheduled run that needs the desktop app
open fails whenever the laptop sleeps. Asked whether a scheduled run may use a session stored on
the server, as Vanta's agent does, the user said yes.

## Decision

- **Trusted code captures evidence, never the agent.** A `capture` browser step is run by the
  browser worker, not passed to agent-browser as the model wrote it: it captures the page the
  browser shows (in the desktop app through the tab's own `webContents` debugger, ADR 0049) and
  reads the address, title, viewport and a hash of the page text from the browser itself. The
  browser tool, in the agent's server process, reads the file, uploads it to the API with the
  chat's token and deletes it, inside the same call. The model gets back only a `cap_` id, never
  the file or its path. A scheduled run's capture is made by the `BrowserRunner` in the API.
- **The API is the witness.** It computes SHA-256 of the original, records its own receive time,
  keeps the original unchanged, writes a stamped copy (a footer with the UTC time, URL, actor,
  capture id and the original's hash), hashes that too, and stores a manifest. When
  `EVIDENCE_TSA_URL` is set, it gets an RFC 3161 timestamp token for the manifest hash.
- **Proofs can carry a capture.** `add_evidence_proof` takes an optional `capture_id`. It stays
  a change call, so the chat's permission mode decides: Manual asks, Auto and Bypass attach,
  Plan refuses. A workflow run attaches without asking: the publisher approved it.
- **Captures are taken at a desktop width.** A chat's pane is narrow, and a narrow page shows its
  compact layout without columns such as a users page's admin roles. The desktop app lays a native
  tab out at 1440 px for each screenshot and gives it back to the pane after (`wideScreenshot`);
  the sandbox browser is widened by the worker. The person's view never changes size.
- **A full-page capture holds every row.** Consoles such as Google Admin scroll a list inside
  its own panel, so a full-page screenshot saw only its first screen. Before a full-page capture
  the worker lets every such panel and the boxes that clip it grow to their content's height
  (`EXPAND_SCROLLERS` in `@comp/core/browser-steps`), and puts them back right after; the stamped
  PDF splits the tall capture into pages. A list split into pages still needs one capture per page.
- **The agent explores and collects.** Auditors accept screenshots and exports, so the agent
  collects all a system can give for the open items: it opens neighbouring pages, filters and
  settings, captures each, and attaches each capture to every item it supports, even in part. It
  doesn't stop while an open item could be shown by a page it hasn't opened.
- **A capture proves every item it satisfies.** The agent reads the workspace's whole evidence
  list (`list_evidence`) and attaches one capture to each item the page proves, not to one item
  it picked. It judges which items fit: no fixed table maps pages to items. A capture made for
  one item stays proof only for it; one taken for several names none. A scheduled capture
  carries all its recurring items (`alsoEvidenceIds`) and runs as often as the most frequent.
- **Stored browser sign-ins.** An owner or admin can save a sign-in for scheduled use: one
  `browser_signin` row (`bsn_`) per site and account, holding the session cookies for the site's
  domains, sealed with AES-256-GCM as connection credentials are (HKDF of `BETTER_AUTH_SECRET`,
  bound to `browser-signin:<ws>:<bsn>`). The desktop main process reads the cookies from the
  partition and sends them to the API with a one-time code the window asked for; they never pass
  through the renderer, the agent, a shape, a log, a tool result or a step token. Only the
  `BrowserRunner` opens them.
- **Scheduled captures run without a model.** A `browser_capture` workflow step replays a recipe
  (URLs, a ready check, capture settings, the evidence id) in a Vercel Sandbox that reaches only
  the recipe's hosts. Its steps can only open, scroll, wait and capture. After each run the
  runner seals the rotated cookies back.
- **A lost sign-in waits for a person.** When the ready check lands on a sign-in page or sees
  another identity, the sign-in becomes `needs_login`, one `browser.signin_lost` event is
  recorded, and its runs wait. The event opens a task for the sign-in's owner and notifies them
  (desktop and Slack). Its link opens the site in the Browser pane; when the person has signed
  in and the ready check passes, main saves the new cookies and the runs continue. Nothing
  retries a sign-in by itself, as with `needs_reconnect`.

- **A site that binds a session to its computer runs on its owner's desktop.** A sign-in has a
  `runner`: `sandbox` (the browser runner) or `desktop`. A fresh sign-in (no run since it was
  saved) that the runner finds lost moves to `desktop` at once, instead of asking for a sign-in
  that would fail the same way; owners and admins can also move one by hand. A desktop sign-in's
  step writes one `desktop_capture_job` and waits. The owner's next device check-in answer
  carries the pending jobs; the desktop app's main process opens each page in a hidden window in
  the member's browser partition (where they signed in), behind the network guard and a chat
  browser page's guards (any window in a browser partition gets them), captures it through its
  debugger and posts what it saw with the device token. The page's text never leaves the
  computer, only its hash and whether it shows the expected text and account. The API judges the
  answer with the runner's own rules, stores the capture and wakes the step, which adds the
  proof. No new timer: jobs ride on the check-ins the app already makes.

## Consequences

- A stored sign-in is a full session of that account, often an admin. Saving one needs an owner
  or admin and a consent step that names the site and the account and recommends a read-only
  service account. Workspace settings lists every sign-in with its last use; deleting it, or the
  owner leaving the workspace, stops its runs.
- Some sites bind a session to a device or an address. Those sign-ins run in their owner's desktop
  app, so their captures wait for that app to check in (at most an hour while it is open), and a
  laptop that stays closed delays them. The hidden capture window is the second place the desktop
  app shows a page that is not the app (after chat browser tabs); it has their guards and none of
  the app window's rights.
- The agent's own rule stays: it never reads, prints, exports or publishes cookies.
- Proof files stay private (`ComplianceFiles`); captures add a stamped copy, a manifest and a
  timestamp token beside the original.
