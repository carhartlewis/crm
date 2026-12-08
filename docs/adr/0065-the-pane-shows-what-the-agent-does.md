# 0065: The Browser pane shows what the agent does, and holds the page still during shots

**Status:** accepted (2026-12). Supersedes parts of [0047](0047-browser-stream-transport.md)
(frames, input and the cursor's watching rule during a shot), [0049](0049-native-chat-browser.md)
(which tab the native pane shows), [0052](0052-browser-agent-steps-and-haiku.md) (no tab refresh
while the agent's steps run) and [0058](0058-evidence-captures-and-browser-sign-ins.md) (how the
person's view stays the same size during a capture). The list is under "What this supersedes".

## Context

People watch the agent in the Browser pane, and they found it chaotic. The agent's cursor
explained clicks and typing (0047, 0052), but nothing explained the other steps:

- **Shots.** A `capture` on a pane narrower than 1440 px widened the sandbox page, so the pane
  showed squashed 1440×900 frames, then the snap back. A full-page capture also showed the page's
  scrolling panels growing to their full height (`EXPAND_SCROLLERS`, 0058). In the desktop app,
  `Emulation.setDeviceMetricsOverride` reflowed the shown webview in the same way. 0058 says the
  person's view never changes size, but in practice it did.
- **Tabs.** The worker refreshed the agent's tab only between calls (0052), so the pane followed a
  `tab new` late, and the cursor of a later step in the same call was tagged with the old tab. A
  state update that changed the active tab painted nothing until the next frame came. When the
  agent closed the tab the person was looking at, the pane stayed on a dead frame.
- **Native follow.** One click on any tab in the native strip set `picked` for good, so the pane
  stopped following the agent even when the click was on the agent's own tab.
- **Navigation, scrolls and waits** showed no sign that the agent caused them, and the last
  cursor stayed where the page had moved away from it.
- **Watching.** The sandbox pane never sent `watching`, so the cursor's lead played only while
  frames were being acked, which stops on an idle page.
- The chat named every browser call "Browser".

## Decision

### One activity message per step

- **The worker sends `{t: "activity"}`** on its socket for each step the pane should explain
  (`browserActivity` in `@comp/core/browser-stream`). A start and its end share a `run` (a random
  id per worker start) and an `id` that goes up by one per cue. Each carries a `kind`, the `tab`
  it plays on (for a tab change, the new tab, with `from`), the chip's words (`label`, at most
  160 characters) and a lifetime (`ttlMs`). An end carries `done` or `failed`.
- **Kinds.** `stepActivity` in `@comp/core/browser-steps` maps a step to one:
  - `shot`: `screenshot` (`--full` for a full page) and `capture` (full page unless `viewport`),
    with `evidence` for a capture.
  - `navigate`: `open`, `back`, `forward` and `reload`.
  - `scroll`, with its direction.
  - `tab`: `tab new`, `tab <id>` and `tab close`.
  - `wait`.

  Clicks, typing and reads get no cue: the cursor already shows them.
- **The messages are not gated.** They are small, sent while the step runs, and add no time to
  it. The view hub passes them to every pane unchanged and never writes them to the stored view
  state. A pane that attaches gets the running cue again, with what is left of its lifetime. Old
  panes drop the unknown message.
- **When a cue ends.** A shot, scroll or wait ends when its step does. A navigation shows as
  loading until the next step that reads the page has waited for it, the next cued step starts,
  or the call ends. A tab cue comes from the tab listing after the step (below).
- **The chat uses the same words.** The `browser` tool's `label.start` is `callLabel(steps)`, the
  words of the call's first step with a cue, or "Using the browser".

### The pane keeps only the latest cue

`apps/web/src/lib/browser-activity.ts` reduces the messages into one view for the overlay, with
injected timers:

- A start replaces the current cue when its run is new or its id is higher. An end counts only
  when its run and id match. A cue with no end clears after its lifetime.
- **Timing lives in the store, not the overlay.**
  - A shot's done words wait until its 720 ms drag has played. They stay 1800 ms, or 1200 ms for
    a failed shot.
  - A done shot's thumbnail is apart from its cue: it comes once the drag has played and stays
    2400 ms, even when the agent's next step has already replaced the cue or moved the page. The
    shot's image is kept until its thumbnail has gone.
  - A tab end that the pane follows waits until a frame or still of the new tab, taken since the
    cue started, has painted, or 600 ms. The new tab's first frames often arrive before the
    worker sends the end.
  - A chip stays at least 600 ms. A start within 300 ms of the last chip leaving keeps that chip
    and only changes its words, so a call reads as one sentence.
  - A new wait's chip appears after 400 ms, so a short wait shows nothing.
  - Only the first shot in 3 s plays the drag. Evidence always does.
- The cue clears when the pane closes, when the stream ends, when its socket opens again (the
  worker sends the running cue again), and when its tabs have left the browser's tab list.

### One overlay in both modes

`AgentActivity` in `@comp/ui` draws the view over the sandbox canvas and over each native tab.
It is `pointer-events-none` and `aria-hidden`; a separate polite live region reads each chip's
first words once. It plays only on the tab the cue is for or the one the agent left, so a person
on another tab sees nothing.

- **Every kind but a scroll** shows a chip at the top centre with the step's words and an icon.
- **A shot** plays like a screenshot tool. The page dims for 120 ms, then a crosshair drags a
  clear selection open over 600 ms: a primary-colour border with corner handles and a light
  tint, and the page's size counting up beside the crosshair. Once the capture lands, the screen
  flashes white, the dim leaves, and a thumbnail of the page slides in at the bottom left with
  "Screenshot taken" or "Saved as evidence". The thumbnail shows on the shot's tab, or on the
  agent's tab once the agent has moved on. The thumbnail is the shot's tab as the shot started:
  its last frame in the sandbox, and one still from main in the desktop app, which also serves a
  full evidence capture's freeze. A full-page selection is open at the bottom. A failed shot has
  no flash or thumbnail and says "Could not take the screenshot". A repeat shot within 3 s
  shows the selection at once.
- **A navigation** shows a thin load bar at the top, which creeps for 1.5 s and completes when
  the page lands.
- **A scroll** shows a short shade at the edge new content comes from, and no chip.
- **A tab change** that the pane follows dims the old page to half while the view switches, and
  reveals the new page once it has painted.
- **A wait** shows only the chip ("Waiting for the page"), after 400 ms.
- **The stale cursor fades.** A shot, navigation, scroll or tab cue that starts on the cursor's
  tab fades the agent's cursor out until its next move.
- **The tab strip marks the agent's tab** with a dot, which scrolls into view and pulses once
  when the agent moves. The button reads "TITLE (agent)" to a screen reader.
- **Sign-in.** While the agent waits for the person to sign in, every cue and the cursor hide,
  and the chip says "Waiting for you to sign in".
- **Reduced motion** keeps the chip and the colours and fades everything else: no drag, no
  crosshair, no flash and a still load bar.

### The page is held still while a shot changes its layout

- **Sandbox.** While the pane shows the agent's tab, the worker holds the view during a capture
  on a pane narrower than 1440 px, any full-page capture and `screenshot --full`. While held:
  - it drops agent-browser's frames before they reach the pane and acks them itself, so the
    stream keeps its pace and the pane keeps the frame from before the shot;
  - it takes no idle stills;
  - it drops the person's mouse and wheel input, which would land on a layout they can't see,
    and queues their keys and text (at most 50) for after.

  On release it applies the queued keys and takes one still of the page as it is again. The
  shot's end waits for that still, at most 1.5 s. Holds nest. Every hold ends at the call's end,
  and the idle loop lets go of one held for more than 30 s. The pane shows a busy cursor during
  an evidence or full-page shot on the shown tab.
- **Desktop.** On a narrow view, `wideScreenshot` asks main to hold the tab before
  `Emulation.setDeviceMetricsOverride`. Main captures the webview (`capturePage`, JPEG 70) and
  sends it to the renderer (`browser:native:hold`). The renderer covers the tab with the image,
  above the webview and below the cursor, and answers `browser:native:held`: at once for a tab
  that isn't shown, after the image decodes for one that is. The shot waits at most 150 ms for
  the hold. After `clearDeviceMetricsOverride`, main ends the hold and the image fades over
  180 ms. Main skips the hold when the window is hidden or minimised. The webview is never
  hidden, moved or set to opacity 0 (0049). The image takes the person's clicks while it is up,
  so they never land on the widened page.
- **Native full-page evidence.** The scrolling panels grow before `wideScreenshot` runs. When
  such a capture starts on the shown tab, the renderer asks main for the same still
  (`browser:native:freeze`), and the worker waits 160 ms (the cursor's lead) before growing the
  panels, while someone watches. Each cover lasts at most 30 s.

### Following the agent

- **The tab refreshes at the step.** After every tab step the worker reads the tab list inside
  the call, so the pane follows at that step and later steps' cursors carry the new tab. A refresh
  asked for during another one runs straight after it.
- **Sandbox follow rule.** The pane moves with the agent when it just connected, when the person
  was on the tab the agent left, when the pane has no tab, or when the agent closed the tab the
  person was on. A state update that changes the active tab paints that tab's last frame at once.
- **Native follow rule.** Clicking the agent's own tab clears `picked`, so the pane follows the
  agent again, as the sandbox pane does. Clicking any other tab still pins it. When the pane moves
  to the agent's new tab because the agent did, the tab fades in from half opacity over 180 ms.
- **Native tab cues.** The desktop pane moves by itself (0049), so the worker sends a tab
  change's start and end together, only for the chip.

### Watching

The sandbox `Viewport` sends `watching` every 2 s while the document is visible, from its mount
effect, so a chat card's still doesn't count. `NativePage` uses the same helper. The worker still
counts a pane as watching for 3 s, and the cursor's lead plays only then.

## What this supersedes

- **0047:**
  - "One frame in flight": during a hold the worker acks frames no pane saw.
  - "Input goes direct": during a hold, mouse and wheel input is dropped and keys wait.
  - The cursor's watching rule: the sandbox pane now says it watches, as a native pane does.
- **0049:**
  - Which tab the native pane shows: picking the agent's tab follows the agent again.
  - A followed tab is revealed from half opacity.
  - During a hold, a still covers the shown webview.
- **0052:** "The worker skips its background tab refresh while the agent's commands run" still
  holds for the idle loop, but a tab step now refreshes the agent's tab inside the call.
- **0058:** "The person's view never changes size" is now true for what the person sees: the
  sandbox holds frames, and the desktop covers the webview, while the page is wider or taller for
  the shot.

## Consequences

- A capture on a narrow pane no longer shows the widening, the panels growing or the snap back,
  in either mode. Old panes get the sandbox hold too, because it is in the worker.
- Sandbox shots take no longer. A narrow-pane native shot takes up to 150 ms longer for the hold,
  and a watched native full-page capture 160 ms longer.
- The person's clicks and scrolls during a sandbox hold are lost, not applied to the wrong
  element. Their typing is kept. On the desktop, clicks on the cover do nothing.
- A person who parks on the agent's tab in the desktop app now moves with the agent, as in the
  sandbox.
- A navigation with no later read ends at the call's end, which can be before the page has
  loaded, so the load bar can complete early. Its lifetime is the backstop.
- The chat's label names the whole call; the chip names the current step. They agree on the
  first step.
- Changing the worker, `browser-stream.ts` or `browser-steps.ts` changes the worker's version, so
  running chat browsers restart on their next call after the deploy (tabs close; the profile
  stays).
- The worker's hold, cue ids and tab-change rules are pure helpers in
  `apps/agent/shared/browser/activity.ts` with tests; the worker itself has none. As built, the
  hold and the follow have not been timed with `apps/agent/scripts/browser-perf.ts` (it still
  sends the removed `control` action) or checked by hand in either mode.
- Not verified: whether agent-browser 0.45.0 sends `Target.activateTarget` or only
  `Page.bringToFront` for `tab <id>` in native mode. If only the second, the desktop does not move
  the agent's tab until its next input or navigation, and the native reveal comes a step after
  the chip.
