/*
 * `bun release-plan.ts`: decides what the Release desktop workflow ships (ADR 0051), as in T3 Code.
 *
 * - Nightly: every 30 minutes the schedule asks; it releases `main` when it has commits the last
 *   nightly lacks, that nightly is at least six hours old, and CI passed on the commit. A manual
 *   nightly skips those checks. `PAUSE_NIGHTLY=true` (a repository variable) stops the schedule.
 * - Stable: a manual run promotes the latest nightly's commit, so stable only ships what nightly
 *   already ran. Pushing a `vX.Y.Z` tag ships that commit instead.
 *
 * Versions come from releases, not commits: the next version is the latest stable's patch plus
 * one, or `apps/desktop/package.json`'s version when that is higher (raise it to start a minor).
 * Tags are `v<version>`: electron-updater only follows tags that are semver.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";

export type ReleaseChannel = "stable" | "nightly";

export interface PublishedRelease {
  readonly tag: string;
  readonly prerelease: boolean;
  readonly draft: boolean;
  readonly publishedAt: string | null;
}

export interface ReleasePlan {
  readonly channel: ReleaseChannel;
  readonly version: string;
  readonly tag: string;
  readonly ref: string;
  readonly name: string;
  /** The same channel's previous release, where the notes start. */
  readonly previousTag: string | null;
}

/** Nightlies wait this long after the last one, as in T3 Code. */
export const NIGHTLY_GAP_MS = 6 * 60 * 60 * 1000;

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** The version a release tag names (`v1.2.3`, or the first release's `desktop-v0.1.0`). */
export function versionOfTag(tag: string): string | null {
  const version = tag.replace(/^(desktop-)?v/, "");

  return VERSION.test(version) ? version : null;
}

export function isNightlyVersion(version: string) {
  return /-nightly\.\d{8}\.\d+$/.test(version);
}

function parts(version: string) {
  const match = VERSION.exec(version);

  if (!match) throw new Error(`Not a release version: ${version}`);

  return [Number(match[1]), Number(match[2]), Number(match[3])] as const;
}

/** Compares the x.y.z cores only; prerelease suffixes are ignored. */
export function compareCore(a: string, b: string) {
  const [x, y] = [parts(a), parts(b)];

  for (const index of [0, 1, 2] as const) if (x[index] !== y[index]) return x[index] - y[index];

  return 0;
}

export function coreOf(version: string) {
  return parts(version).join(".");
}

/** The next stable version: the latest stable's patch plus one, unless the package floor is higher. */
export function nextVersion(latestStable: string | null, floor: string) {
  if (!latestStable) return coreOf(floor);
  const [major, minor, patch] = parts(latestStable);
  const bumped = `${major}.${minor}.${patch + 1}`;

  return compareCore(coreOf(floor), bumped) > 0 ? coreOf(floor) : bumped;
}

export function nightlyVersion(base: string, at: Date, runNumber: number) {
  const date = at.toISOString().slice(0, 10).replaceAll("-", "");

  return `${base}-nightly.${date}.${runNumber}`;
}

/** The newest published release of a channel. */
export function latestOf(published: readonly PublishedRelease[], channel: ReleaseChannel) {
  return published
    .filter((release) => {
      const version = versionOfTag(release.tag);

      if (release.draft || !release.publishedAt || !version) return false;

      return channel === "nightly"
        ? release.prerelease && isNightlyVersion(version)
        : !release.prerelease && !version.includes("-");
    })
    .toSorted((a, b) => Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? ""))[0];
}

export interface NightlyCheck {
  readonly lastNightly: PublishedRelease | undefined;
  readonly now: number;
  /** How the candidate compares with the last nightly's tag (GitHub's compare status). */
  readonly comparison: "ahead" | "behind" | "identical" | "diverged" | undefined;
  readonly ciPassed: boolean;
}

export interface NightlyDecision {
  readonly due: boolean;
  readonly reason: string;
}

/** Whether a scheduled run releases a nightly now, and why not. */
export function nightlyDue(check: NightlyCheck): NightlyDecision {
  if (!check.ciPassed) return { due: false, reason: "CI hasn't passed on this commit yet." };

  if (!check.lastNightly) return { due: true, reason: "No nightly has been published yet." };

  const age = check.now - Date.parse(check.lastNightly.publishedAt ?? "");

  if (age < NIGHTLY_GAP_MS)
    return { due: false, reason: `${check.lastNightly.tag} is less than six hours old.` };

  if (check.comparison !== "ahead")
    return { due: false, reason: `No commits since ${check.lastNightly.tag}.` };

  return { due: true, reason: `New commits since ${check.lastNightly.tag}.` };
}

const Release = Schema.Struct({
  tag_name: Schema.String,
  prerelease: Schema.Boolean,
  draft: Schema.Boolean,
  published_at: Schema.NullOr(Schema.String),
});

const decodeReleases = Schema.decodeUnknownSync(Schema.Array(Release));

const decodeComparison = Schema.decodeUnknownSync(
  Schema.Struct({ status: Schema.Literals(["ahead", "behind", "identical", "diverged"]) }),
);

const decodeCommit = Schema.decodeUnknownSync(Schema.Struct({ sha: Schema.String }));

const decodeCheckRuns = Schema.decodeUnknownSync(
  Schema.Struct({
    check_runs: Schema.Array(Schema.Struct({ conclusion: Schema.NullOr(Schema.String) })),
  }),
);

const decodePackage = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

function env(name: string) {
  return process.env[name]?.trim() || undefined;
}

function required(name: string) {
  const value = env(name);

  if (!value) throw new Error(`${name} is not set`);

  return value;
}

async function github(path: string, allowMissing = false) {
  const response = await fetch(
    `https://api.github.com/repos/${required("GITHUB_REPOSITORY")}${path}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${required("GITHUB_TOKEN")}`,
        "x-github-api-version": "2022-11-28",
      },
    },
  );

  if (allowMissing && response.status === 404) return undefined;

  if (!response.ok) throw new Error(`GitHub ${path} answered ${response.status}`);

  return response.json();
}

async function releases(): Promise<PublishedRelease[]> {
  const all: PublishedRelease[] = [];

  for (let page = 1; page <= 10; page++) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order until one comes back short.
    const batch = decodeReleases(await github(`/releases?per_page=100&page=${page}`));

    all.push(
      ...batch.map((release) => ({
        tag: release.tag_name,
        prerelease: release.prerelease,
        draft: release.draft,
        publishedAt: release.published_at,
      })),
    );

    if (batch.length < 100) break;
  }

  return all;
}

async function ciPassed(sha: string) {
  const runs = decodeCheckRuns(await github(`/commits/${sha}/check-runs?check_name=quality`));

  return runs.check_runs.some((run) => run.conclusion === "success");
}

function output(values: Record<string, string>) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  const file = env("GITHUB_OUTPUT");

  if (file) appendFileSync(file, `${lines.join("\n")}\n`);
  console.log(lines.join("\n"));
}

function skip(reason: string) {
  console.log(`::notice::${reason}`);
  output({ release: "false" });
}

/** Why nothing ships this run. */
interface Skip {
  readonly skip: string;
}

async function plan(): Promise<ReleasePlan | Skip> {
  const event = required("GITHUB_EVENT_NAME");
  const sha = required("GITHUB_SHA");
  const all = await releases();
  const latestStable = latestOf(all, "stable");
  const latestNightly = latestOf(all, "nightly");
  const stableVersion = latestStable ? versionOfTag(latestStable.tag) : null;
  const floor = decodePackage(readFileSync(join(import.meta.dir, "package.json"), "utf8")).version;
  const base = nextVersion(stableVersion, floor);

  if (event === "push" && env("GITHUB_REF_TYPE") === "tag") {
    const version = versionOfTag(required("GITHUB_REF_NAME"));

    if (!version || version.includes("-"))
      return { skip: `${env("GITHUB_REF_NAME")} is not a stable tag.` };

    return {
      channel: "stable",
      version,
      tag: `v${version}`,
      ref: sha,
      name: `Comp AI ${version}`,
      previousTag: latestStable?.tag ?? null,
    };
  }

  const channel = event === "schedule" ? "nightly" : env("INPUT_CHANNEL");

  if (channel !== "nightly" && channel !== "stable") return { skip: `Unknown channel ${channel}.` };

  if (event === "workflow_dispatch" && env("GITHUB_REF_NAME") !== "main")
    return { skip: `${channel} releases run from main; use Desktop preview for a branch.` };

  if (channel === "nightly") {
    if (event === "schedule") {
      if (env("PAUSE_NIGHTLY") === "true") return { skip: "Nightlies are paused (PAUSE_NIGHTLY)." };

      const comparison = latestNightly
        ? decodeComparison(await github(`/compare/${latestNightly.tag}...${sha}`)).status
        : undefined;

      const due = nightlyDue({
        lastNightly: latestNightly,
        now: Date.now(),
        comparison,
        ciPassed: await ciPassed(sha),
      });

      if (!due.due) return { skip: due.reason };
    }

    const version = nightlyVersion(base, new Date(), Number(required("GITHUB_RUN_NUMBER")));

    return {
      channel,
      version,
      tag: `v${version}`,
      ref: sha,
      name: `Comp AI Nightly ${version} (${sha.slice(0, 12)})`,
      previousTag: latestNightly?.tag ?? latestStable?.tag ?? null,
    };
  }

  if (!latestNightly) return { skip: "Stable promotes the latest nightly, and there is none yet." };

  const nightlyBase = coreOf(versionOfTag(latestNightly.tag) ?? base);
  const version = env("INPUT_VERSION")?.replace(/^v/, "") ?? nightlyBase;

  if (!VERSION.test(version) || version.includes("-"))
    return { skip: `${version} is not a stable version.` };

  if (stableVersion && compareCore(version, stableVersion) <= 0)
    return { skip: `${version} is not newer than the latest stable, ${stableVersion}.` };

  if (await github(`/releases/tags/v${version}`, true))
    return { skip: `v${version} is already released.` };

  const commit = decodeCommit(await github(`/commits/${latestNightly.tag}`)).sha;
  console.log(`::notice::Stable ${version} ships ${commit}, the commit of ${latestNightly.tag}.`);

  return {
    channel,
    version,
    tag: `v${version}`,
    ref: commit,
    name: `Comp AI ${version}`,
    previousTag: latestStable?.tag ?? null,
  };
}

if (import.meta.main) {
  const result = await plan();

  if ("skip" in result) skip(result.skip);
  else
    output({
      release: "true",
      channel: result.channel,
      version: result.version,
      tag: result.tag,
      ref: result.ref,
      name: result.name,
      previous_tag: result.previousTag ?? "",
    });
}
