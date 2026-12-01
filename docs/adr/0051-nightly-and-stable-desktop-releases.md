# 0051: Nightly and stable desktop releases, and pull request previews

**Status:** accepted (2026-12). Supersedes the Releasing decision of
[0046](0046-desktop-releases-and-auto-update.md): releases no longer wait for a hand-pushed tag.

## Context

0046 shipped the desktop app from a `desktop-v<version>` tag pushed by hand after a version bump.
T3 Code, which we follow, releases without tagging: nightlies of `main` publish on a schedule,
and stable promotes a nightly that people have already run. Its pull requests can also get a
signed macOS build on request. Work here also went straight to `main`, with nothing stopping a
change that fails CI.

## Decision

- **Two tracks.** Nightly is a GitHub prerelease on the `nightly` updater channel
  (`nightly-mac.yml`, `nightly.yml`); Stable is the release marked latest (`latest-mac.yml`,
  `latest.yml`). Tags are `v<version>`: electron-updater only follows prerelease tags that are
  semver. The first release keeps its `desktop-v0.1.0` tag.
- **Nightly is automatic.** `.github/workflows/release-desktop.yml` runs every 30 minutes and
  releases `main` when it has commits the last nightly lacks, that nightly is at least six hours
  old, and CI (`quality`) passed on the commit. A manual nightly skips those checks. The repository
  variable `PAUSE_NIGHTLY=true` stops the schedule.
- **Stable is one button.** Running the workflow on `main` with `channel=stable` ships the latest
  nightly's commit, not `main`'s head, so stable only ever contains a build nightly already ran.
  Pushing a `vX.Y.Z` tag ships that exact commit instead.
- **Versions come from releases, not commits.** `apps/desktop/release-plan.ts` takes the latest
  stable's patch plus one, or `apps/desktop/package.json`'s version when that is higher (raise it to
  start a minor). Nightlies are `<next>-nightly.<UTC date>.<run>`; stable promotes the nightly's
  `<next>`. Nothing commits a version bump to `main`, so releases need no write access to it.
- **One app, a track switch.** Nightly and stable builds share the app id, name and data folder.
  Profile settings → Desktop app has Stable / Nightly, saved in `update-track.json` in the app's data
  folder; a build follows its own channel until the person picks. A nightly build on Stable may move
  to an older version, since the latest stable is behind it. We keep one product name so a switch
  never renames the installed app.
- **Pull requests.** `main` has a ruleset: changes arrive through pull requests that pass CI
  (`quality`), squash-merged; force pushes and deletion are blocked. Repository admins can still
  push directly. Auto-merge is on and merged branches are deleted.
- **macOS previews on request.** Labelling a pull request from this repository `preview:mac`
  (`.github/workflows/desktop-preview.yml`) builds, signs and notarizes that commit and comments a
  link to the DMGs; the label comes off, so each preview is a deliberate request. A manual run
  previews any branch. Previews are workflow artifacts, never releases or tags, and are built with
  `--channel preview`, which has no update feed: they are never offered an update, and never offered
  to anyone as one.
- **Packaging is shared.** `.github/actions/package-desktop` installs only `@crm/desktop`'s
  dependencies and runs `package.ts` for one platform and channel, signing on macOS.

## Consequences

- A merged change reaches nightly installs within about six and a half hours, and stable when
  someone presses the button.
- electron-updater finds nightlies through the repository's releases feed, which lists the 10
  newest releases. Nightly every six hours keeps it current; T3 Code also keeps an `update-feed`
  release with a pointer, which we can add if other tags ever crowd the feed.
- Web and API preview environments are not part of this: the repository has no deploy pipeline
  yet. They need a hosting decision (for example Vercel previews with a database branch each).
