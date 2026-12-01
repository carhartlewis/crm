# 0046: The desktop app is released on GitHub Releases and updates itself

**Status:** accepted (2026-11). Its Releasing decision is superseded by
[0051](0051-nightly-and-stable-desktop-releases.md): nightly and stable release without a tag.

## Context

The Electron shell (`apps/desktop`) loads the deployed web app, so most changes reach people on
deploy. The shell itself (main process, preload bridge, Electron) can't: it had no packaging, no
signing and no way to update. We follow T3 Code, which ships its Electron app the same way:
electron-builder, electron-updater and the repository's GitHub Releases as the feed.

## Decision

- **Platforms.** macOS (a dmg and a zip for each of arm64 and x64) and Windows (an NSIS installer for
  x64). The repository is public, so the feed needs no token.
- **Packaging.** `bun run package` in `apps/desktop` runs `package.ts` under Node, the runtime
  electron-builder supports (under Bun it hung on Windows). It runs `build.ts` with `CRM_DESKTOP_RELEASE=1`
  and stages a minimal app: the bundled `dist/` (workspace code and electron-updater inlined) plus the
  universal `macos-haptics` addon, unpacked from the asar. electron-builder never reads the Bun
  workspace. Fuses: no run-as-node, no `NODE_OPTIONS`, no inspector flags, cookie encryption, asar
  integrity and asar-only loading.
- **Origins are baked in.** A packaged app loads the `CRM_WEB_URL` and `CRM_API_URL` it was built
  with (https only; the build fails without them). The Release workflow reads them from the
  repository variables of the same names. Dev builds still read the environment at run time.
- **Signing.** macOS builds are signed with the Bubba AI, Inc. Developer ID Application
  certificate (team `M582RG99H6`), with the hardened runtime, and notarized with an App Store
  Connect API key. Secrets: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`,
  `APPLE_API_ISSUER`, `APPLE_TEAM_ID`. Squirrel.Mac only installs updates signed by the same team.
  Windows builds are unsigned until we have a certificate: they update, but SmartScreen warns on
  first install.
- **Releasing.** Raise `version` in `apps/desktop/package.json` and push a `desktop-v<version>`
  tag. `.github/workflows/release-desktop.yml` packages each platform on GitHub-hosted runners
  (WarpBuild, which comp-neo uses, doesn't support repositories on personal accounts), installing
  only `@crm/desktop`'s dependencies, then publishes one release
  with every installer, blockmap and `latest*.yml` and marks it latest. electron-updater reads the
  repository's latest release, so this repository's other releases, if any, must not be marked
  latest.
- **Updating (as in T3 Code).** The main process checks 15 s after launch and every 4 hours,
  downloads in the background, and installs on quit. The renderer gets the state through the preload
  bridge (`updateState`, `onUpdateState`, `checkForUpdates`, `installUpdate`); the sidebar footer
  shows Restart to update once a version is downloaded, and Profile settings shows the version, the
  state and Check for updates. Updates are off in dev builds, on Linux, and on macOS while the app
  runs outside Applications (Squirrel can't replace it), with that reason shown. electron-updater is
  imported on the first check, not at launch.
- **The DMG window** uses the welcome screen's Paper grain gradient with a stippled arrow to
  Applications. `bun run dmg-background` redraws it in headless Chrome; the PNGs are committed.
- **Version skew.** The web app deploys separately, so it may run inside a desktop build without
  the update bridge. It checks for the methods and shows nothing when they're missing.

## Consequences

- A shell change reaches people within about four hours of a release, at their next quit or when
  they press Restart to update.
- Universal links (applinks) still need an Associated Domains entitlement and provisioning profile
  before they work in a signed build.
- The Developer ID certificate expires on 2027-12-30. Before then, make a new one and replace
  `CSC_LINK` and `CSC_KEY_PASSWORD`. A certificate from the same team keeps updates working.
