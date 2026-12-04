# 0055: The device agent and trust claims

**Status:** accepted (2026-12). Builds on [0054](0054-compliance-hub.md) (phase 4 of the spec).
The separate `apps/device-agent` and its browser enrolment are superseded by
[0056](0056-device-checks-in-the-desktop-app.md): the checks run in the desktop app.

## Context

Phase 4 ports two comp-neo modules: the device agent, which checks a laptop or desktop, and the
trust center, which shows the controls a workspace meets. In comp-neo the device agent signs in
with the member's session and its check-in only refreshes the UI; the agent itself decides
whether a check passed. The trust center stamps `refreshRequestedAt` with about 11 database
triggers and a 5-minute sweep, and nothing tells anyone when a control the public site shows
stops being met.

## Decision

- **The agent has its own credential.** `apps/device-agent` enrols with PKCE: it opens
  `/device-connect` in the browser with its challenge, a state and its loopback port; the signed-in
  member's page asks `POST /api/devices/enrolments` for a one-time `de1_` code (hashed in KV for
  10 minutes, taken atomically, so a wrong verifier spends it) and hands it to
  `http://127.0.0.1:<port>/callback`. The agent trades code and verifier at
  `POST /api/device-agent/enrolments` for a `da1_` token. The API keeps only its SHA-256, rotates it
  on a check-in after 30 days and accepts the previous one for 7 more. `DeviceAgentAuthentication`
  reads only the `Authorization` header, never a cookie, and refuses a removed device, a person who
  left or was archived, and a person who is no longer a member. The agent keeps its token only
  through Electron's `safeStorage`.
- **The API judges the checks.** The agent sends each check's status with its evidence (the
  command, exit code and output); the API's verdict rules check each claim against that output
  (a pass whose output no rule can anchor on is `unverifiable`, a check not reported is `unknown`),
  and `os_up_to_date` is the API's alone (macOS 15 or later, Windows build 26100 or later, Linux not
  judged). A check-in carries the agent's run id, so a retry records no second `device.checked`.
- **Devices connect through one adapter.** The `device` adapter has one fleet source per check
  kind. Its signal passes only when every device of a joining or active person that is expected to
  run the check passed it at a check-in within 7 days, and fails medium with no fix-by otherwise,
  so a device never blocks a control (spec 7.0). The Fail signal rule leaves device signals out;
  the Device check rule opens one task per device and failing kind for the person, and the Device
  return rule opens Collect or wipe for each device of a person who is leaving. The clock turns
  `last_check_in_at` plus 7 days into `device.stale`.
- **The published site is a snapshot.** `trust-claims` keeps one `trust_claim` per active
  framework and linked control, eligible while the control is `passing`. Publishing copies the
  content (frameworks with their eligible controls, subprocessors, published policies) into
  `trust_center.content`; that copy is the record of what the site shows. The listener compares the
  current content with it: a difference sets `stale_at`, and a shown claim that becomes ineligible
  records `trust_center.claim_lost` once per loss. No database trigger and no sweep: the hub's
  events drive it.

## Consequences

- A stolen session cookie cannot report for a device, and a leaked agent token works for one
  device until it is removed or rotated out.
- A new check kind needs a verdict rule in the API and its SCF controls in the adapter; the agent
  only collects evidence.
- A workflow can react to `trust_center.claim_lost` (for example, post to Slack). The public site
  itself is its own spec and reads the published snapshot, never live rows.
