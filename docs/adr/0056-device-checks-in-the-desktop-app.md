# 0056: Device checks run in the desktop app

**Status:** accepted (2026-12). Supersedes the separate device agent of
[0055](0055-device-agent-and-trust-claims.md): its first decision, "The agent has its own
credential", now applies to the desktop app. The rest of 0055 stands.

## Context

0055 shipped the device checks as their own Electron app, `apps/device-agent`. It had a tray icon,
a window, its own release and its own update feed. A member had to download a second app, open it
and connect it through a browser page. We already ship one desktop app that members sign in to.
Two apps means two installs, two update paths and two security reviews.

## Decision

- **One app.** The device checks live in `apps/desktop/src/device-checks/`, in the main process
  only. There is no new window, tray icon or menu bar item. `apps/device-agent`, its release
  workflow and the `/device-connect` page are gone.
- **When they run.** In a packaged build, or a dev build started with `COMP_DEVICE_CHECKS=1`. Only
  while a member is signed in to a workspace in the window. The first check runs 15 s after
  sign-in or launch, then on the API's interval (`DEVICE_CHECK_IN_SECONDS`). A failed check-in is
  retried with the same run id, as before.
- **Enrolment is automatic.** The window tells main who is signed in (`deviceChecks.setAccount`).
  When the computer has no token for that member and workspace, main makes a PKCE verifier and
  sends the window only its challenge. The window asks `POST /api/devices/enrolments` with its
  session and hands the `de1_` code back (`deviceChecks.enrol`). Main trades code and verifier at
  `POST /api/device-agent/enrolments` for a `da1_` token. The verifier and the token never reach
  the window. The IPC is checked like every other: only from the app's top-level frame, and every
  argument is decoded.
- **One token per member and workspace.** Main keeps each token in its own file, encrypted with
  Electron's `safeStorage`. Without the keystore it keeps nothing. A sign-out or a workspace
  switch stops the checks of the old pair; switching back uses its token again.
- **A 401 enrols again.** The token is dropped and main asks the window for a new code once. If
  the new token is refused too, main waits until the window reports the account again, at most
  once every 10 minutes.
- **The API is unchanged, but for one field.** The enrolment and check-in endpoints and
  `DeviceAgentAuthentication` stay as 0055 describes. Check-ins still send `agent_version`, now
  the desktop app's version. Both enrolment answers name the workspace's id
  (`workspace.id`), because the code is minted for the server session's active workspace, which
  moves before the window's cached session during a switch: the window hands back only a code for
  the workspace it asked for, and main keeps a token only for the pair it enrolled.
- **Main's requests.** Enrolment and check-ins go through Chromium's network stack in their own
  in-memory session (`device-checks`), so the system proxy applies and the window's cookies are
  never sent. A sign-out or workspace switch aborts a check-in in flight and sends nothing for a
  check-in whose checks were still running. On Linux, the `basic_text` backend counts as no
  keystore.
- **Where devices show.** Only on the person sheet's Devices tab, the one list of a person's
  devices. People has no Devices view: a device row opens the device sheet stacked over the
  person's, and a ⌘K device result opens the person's sheet on Devices with the device's sheet
  over it.
- **Download.** The person sheet's Devices tab says to install the Comp AI desktop app and sign
  in, with a link to the repository's latest release (`DESKTOP_DOWNLOAD_URL`), which is the desktop
  app's newest stable build. `release-desktop.yml` ships the checks with the app. The checks start
  with the first stable release after this change: stable 0.1.0 has none, so a stable is promoted
  (`release-desktop.yml`, `channel=stable`) once this merges.
- **Older builds.** The web app checks for `deviceChecks` on the bridge and does nothing without
  it, so a desktop build from before this change still works.

## Consequences

- A member who signs in to the desktop app adds their computer without another step.
- Removing a device still ends its token. If the app on it is still signed in, its next check-in
  gets a 401 and the device enrols again. To stop a computer for good, sign out of it, or mark the
  person as left.
- Each check kind still needs a verdict rule in the API. The desktop app only collects evidence.
- Installs of the old device agent stop updating. Their tokens keep working until they are
  removed; the desktop app enrols the same computer again and reuses its row (same person and
  hardware id).
