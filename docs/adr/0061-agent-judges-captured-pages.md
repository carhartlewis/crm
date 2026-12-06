# 0061: The agent judges what a scheduled capture's page shows

**Status:** accepted (2026-12). Amends [0058](0058-evidence-captures-and-browser-sign-ins.md):
"Scheduled captures run without a model" and "The page's text never leaves the computer, only
its hash and whether it shows the expected text and account".

## Context

A scheduled capture decided whether its page was ready with fixed rules in the API: a known
sign-in address meant "signed out", and the step's account and expected text had to be in the
page's visible text. Google Admin shows the signed-in account only in the label of its account
button, never as visible text. So every capture of a Google Admin page was judged "signed out",
even with a good session. The sign-in became `needs_login`, the member was told to sign in again,
and signing in could not fix it. The desktop app opened the page again at every hourly check-in,
and the canvas showed only "Resumes in 1d".

Fixed rules also miss pages that a model reads easily: "Verify it's you" re-authentication,
account choosers, single sign-on pages on other hosts, bot checks and error pages. A fixed text
match also fails when a page's wording changes but it still proves the item.

Comp AI is agentic first: decisions about what something means belong to the agent, not the API.

## Decision

- **The agent judges the page.** The `comp` agent has a route, `POST /eve/v1/captures/judge`,
  that only the API calls (with `AGENT_PROXY_SECRET` and no member). It takes the page's address,
  title, sites, the step's account, its proof summary (what the page must show), its expected
  text, and a **reading**. It answers one verdict: `ready`, `signed_out`, `verify_identity`,
  `wrong_account`, `changed` or `error`, with a reason that the step's log shows.
- **Fixed facts first, then Jev.** A page off the sign-in's sites, or a known sign-in address,
  is `signed_out` without a model. Jev (`typesafe-ai/jev`) reads the rest and answers fixed
  questions with probabilities: which kind of page this is, whether another account is signed
  in, and whether the page shows what the capture is for. The agent's thresholds, not the model,
  make the verdict. Jev reads text only, so the judge reads the page's text, not the screenshot.
- **The reading.** The capturer (the runner's sandbox script or the desktop app's hidden window)
  reads the visible text (at most 8,000 characters) and the `aria-label`, `title` and `alt`
  values (at most 2,000), where consoles name the signed-in account. The API sends it to the
  agent and keeps none of it. The capture still stores only the PNG, its facts and the hash of
  the whole text. The PNG already shows the same text, so this adds little that was not already
  sent.
- **The API acts on the verdict.** `ready` stores the capture and adds the proof. The three
  sign-in verdicts lose the sign-in. `changed` fails the step as a changed page; `error` fails it
  as a page that did not work. Only `signed_out` on a fresh sign-in moves it to the desktop
  runner: "verify it's you" or another account would ask the same on the desktop.
- **No verdict is not a failure.** When the agent or Jev does not answer, the step waits 15
  minutes and asks again; a desktop job stays queued. Nothing is lost or failed.
- **Desktop jobs back off, and a sign-in runs them at once.** A desktop answer that needs a
  sign-in, or was not judged, comes back as `retry`. The app then skips the job for 2 hours,
  then 4, then 8, so a lost sign-in does not open its page at every check-in. The app watches
  the member's browser partition (the same one chat tabs use): when the job's site sets cookies
  outside a capture, the app runs the job about 10 seconds later. A sign-in in any chat's
  browser in the desktop app therefore finishes the waiting capture and wakes its run.
- **A native notice comes from the desktop app.** When a desktop job comes back as needing a
  sign-in, the app's main process shows a macOS notification, "Sign in to google.com again",
  at most once every 4 hours for each sign-in. Main does the hourly check-ins even with the
  window closed, so the notice does not need the page open. A click opens the window and starts
  the chat whose browser opens the sign-in page; the capture runs by itself after. With the
  window in front, the page shows a toast with a Sign in button instead.
- **Reminders.** A step that looks again while its sign-in still needs one touches the
  sign-in's `updated_at`. The web app shows its notice again on that change, at most once an
  hour per sign-in (in the desktop app, only as a toast for desktop sign-ins, as main owns the
  native notice). Slack nudges keep their 6-hour window.
- **A wait for a sign-in has a cap.** A run that still waits for a sign-in 7 days after it
  started fails its step at the next daily look, with one last Slack message and notice to the
  owner. The error says to sign in and press Run now; the next scheduled run tries again too.
  The desktop app's job for that step ends with it. Stopping a run also ends its desktop jobs.
- **The canvas says what a step waits for.** A waiting capture step shows "Needs sign-in" with
  a **Sign in** button, which starts the same chat as the notice, or "Waiting for desktop" or
  "Waiting for the agent". It no longer shows only a timer.

## Consequences

- Each scheduled capture makes one Jev call, with a few thousand tokens of page text. Jev input
  costs about $0.04 per million tokens and its output nothing, so the cost is negligible.
- Captures need the agent and AI Gateway credentials (`AI_GATEWAY_API_KEY` or
  `VERCEL_OIDC_TOKEN` on the agent). Without them every capture waits; none fails.
- The page is untrusted text. Jev only picks from fixed answers, so a page that tries to talk
  the judge round can at most get its own capture accepted, and the stamped PNG shows what it
  was.
- A desktop app from before this ADR sends no reading. The agent then judges from the address
  and title alone.
- The API keeps no rule about page contents. A change to how pages are judged is a change to the
  agent (`apps/agent/agents/comp/agent/lib/page-judge.ts`).
