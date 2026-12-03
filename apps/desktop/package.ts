/*
 * `bun run package [--mac | --win] [--dir] [--unsigned] [--version <v>] [--channel <c>]`: a release
 * build of the desktop app in release/. It never publishes; the Release desktop workflow uploads the
 * files to a GitHub release (ADR 0046, ADR 0051).
 *
 * `--version` defaults to apps/desktop/package.json's. `--channel` picks the update feed baked in:
 * `stable` (latest-mac.yml, latest.yml), `nightly` (nightly-mac.yml, nightly.yml, from GitHub
 * prereleases) or `preview`, which has none, so a preview build is never offered an update.
 *
 * Needs COMP_WEB_URL and COMP_API_URL (the production origins, baked in). Signed macOS builds read
 * CSC_LINK and CSC_KEY_PASSWORD (Developer ID Application .p12) and notarize with APPLE_API_KEY
 * (path to the .p8), APPLE_API_KEY_ID and APPLE_API_ISSUER.
 *
 * Runs under Node, the runtime electron-builder supports: under Bun it hung on Windows while
 * converting the icon.
 */
import type { Configuration } from "electron-builder";
import electronBuilder from "electron-builder";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { APPLICATIONS_X, APP_X, HEIGHT, ICON_SIZE, ICON_Y, WIDTH } from "./assets/dmg/layout.ts";

const NAME = "Comp AI";
const APP_ID = "ai.trycomp.desktop";

/** The GitHub repository whose releases are the update feed. */
const UPDATE_REPOSITORY = process.env["COMP_DESKTOP_UPDATE_REPOSITORY"] ?? "carhartlewis/crm";

/** The staged app's package.json: only what electron-builder and the app read. */
interface StagedPackage {
  name: string;
  productName: string;
  version: string;
  description: string;
  author: string;
  main: string;
  dependencies?: Record<string, string>;
}

const { values: flags } = parseArgs({
  options: {
    mac: { type: "boolean" },
    win: { type: "boolean" },
    dir: { type: "boolean" },
    unsigned: { type: "boolean" },
    version: { type: "string" },
    channel: { type: "string", default: "stable" },
  },
});

const { build, Platform } = electronBuilder;
const here = import.meta.dirname;
const assets = join(here, "assets");
const require = createRequire(join(here, "package.json"));
const desktop = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const version = flags.version ?? String(desktop.version);
const channel = flags.channel;

if (channel !== "stable" && channel !== "nightly" && channel !== "preview")
  throw new Error("--channel must be stable, nightly or preview");

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`Bad --version ${version}`);

const electronVersion = String(require("electron/package.json").version);
const platform = flags.win ? "win" : flags.mac || process.platform === "darwin" ? "mac" : "win";
const [owner, repo] = UPDATE_REPOSITORY.split("/");

if (!owner || !repo) throw new Error(`COMP_DESKTOP_UPDATE_REPOSITORY must be owner/repo`);

const compiled = spawnSync("bun", ["build.ts"], {
  cwd: here,
  env: { ...process.env, COMP_DESKTOP_RELEASE: "1" },
  stdio: "inherit",
});

if (compiled.status !== 0) process.exit(1);

// The packaged app is the bundle plus the one native addon; everything else is inlined.
const stage = mkdtempSync(join(tmpdir(), "comp-desktop-"));
const haptics = platform === "mac";

try {
  cpSync(join(here, "dist"), join(stage, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith(".map"),
  });

  if (haptics) {
    const addon = dirname(require.resolve("macos-haptics/package.json"));
    mkdirSync(join(stage, "node_modules"), { recursive: true });
    cpSync(addon, join(stage, "node_modules", "macos-haptics"), { recursive: true });
  }

  const app: StagedPackage = {
    name: "comp-ai",
    productName: NAME,
    version,
    description: "Comp AI, the compliance platform",
    author: "Bubba AI, Inc.",
    main: "dist/main.cjs",
  };

  if (haptics)
    app.dependencies = { "macos-haptics": require("macos-haptics/package.json").version };

  writeFileSync(join(stage, "package.json"), JSON.stringify(app));
  // A lockfile tells electron-builder to collect the addon with npm, not this Bun workspace.
  writeFileSync(
    join(stage, "package-lock.json"),
    JSON.stringify({ name: "comp-ai", version, lockfileVersion: 3, packages: {} }),
  );

  const signed = platform === "mac" && !flags.unsigned;

  if (platform === "mac" && !flags.unsigned && !process.env["CSC_LINK"])
    console.warn("CSC_LINK is not set: signing with a Developer ID identity from the keychain.");

  const config: Configuration = {
    appId: APP_ID,
    productName: NAME,
    copyright: "Copyright © Bubba AI, Inc.",
    artifactName: "Comp-AI-${version}-${arch}.${ext}",
    electronVersion,
    npmRebuild: false,
    directories: { output: join(here, "release"), buildResources: assets },
    files: ["dist/**/*", "package.json"],
    asarUnpack: ["**/*.node"],
    electronFuses: {
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
      // Flipping fuses voids the ad hoc signature; an unsigned Mac build needs it back to launch.
      resetAdHocDarwinSignature: platform === "mac" && !signed,
    },
    // Writes the channel's update files next to the installers and app-update.yml into the app.
    publish:
      channel === "preview"
        ? null
        : channel === "nightly"
          ? { provider: "github", owner, repo, channel: "nightly", releaseType: "prerelease" }
          : { provider: "github", owner, repo, releaseType: "release" },
    mac: {
      target: [
        { target: "dmg", arch: ["arm64", "x64"] },
        // electron-updater installs from the zip; the dmg is for first installs.
        { target: "zip", arch: ["arm64", "x64"] },
      ],
      icon: join(assets, "icon.icns"),
      category: "public.app-category.business",
      hardenedRuntime: true,
      ...(signed ? { notarize: Boolean(process.env["APPLE_API_KEY"]) } : { identity: null }),
    },
    dmg: {
      title: "${productName} ${version}",
      background: join(assets, "dmg-background.png"),
      iconSize: ICON_SIZE,
      // The window's height includes Finder's title bar, above the art.
      window: { width: WIDTH, height: HEIGHT + 32 },
      contents: [
        { x: APP_X, y: ICON_Y, type: "file" },
        { x: APPLICATIONS_X, y: ICON_Y, type: "link", path: "/Applications" },
      ],
    },
    win: {
      target: [{ target: "nsis", arch: ["x64"] }],
      icon: join(assets, "icon.png"),
    },
    nsis: {
      oneClick: true,
      perMachine: false,
      differentialPackage: true,
    },
  };

  const artifacts = await build({
    projectDir: stage,
    targets: (platform === "mac" ? Platform.MAC : Platform.WINDOWS).createTarget(
      flags.dir ? "dir" : null,
    ),
    config,
    publish: "never",
  });

  for (const artifact of artifacts) console.log(artifact);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
