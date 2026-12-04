/*
 * `bun run package [--mac | --win | --linux] [--dir] [--unsigned] [--version X.Y.Z]`: a release build
 * of the device agent in release/, at `--version` or package.json's version. It never publishes;
 * `.github/workflows/release-device-agent.yml` does. Needs COMP_WEB_URL and COMP_API_URL (the production
 * origins, baked in). Runs under Node, the runtime electron-builder supports.
 */
import electronBuilder from "electron-builder";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { builderConfig, NAME } from "./electron-builder.config.ts";

const { values: flags } = parseArgs({
  options: {
    mac: { type: "boolean" },
    win: { type: "boolean" },
    linux: { type: "boolean" },
    dir: { type: "boolean" },
    unsigned: { type: "boolean" },
    version: { type: "string" },
  },
});

const { build, Platform } = electronBuilder;
const here = import.meta.dirname;
const require = createRequire(join(here, "package.json"));
const agent = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const electronVersion = String(require("electron/package.json").version);

const platform = flags.win
  ? Platform.WINDOWS
  : flags.linux
    ? Platform.LINUX
    : flags.mac || process.platform === "darwin"
      ? Platform.MAC
      : process.platform === "win32"
        ? Platform.WINDOWS
        : Platform.LINUX;

const compiled = spawnSync("bun", ["build.ts"], {
  cwd: here,
  env: { ...process.env, COMP_DEVICE_AGENT_RELEASE: "1" },
  stdio: "inherit",
});

if (compiled.status !== 0) process.exit(1);

// The packaged app is the bundle and nothing else: every dependency is inlined.
const stage = mkdtempSync(join(tmpdir(), "comp-device-agent-"));

try {
  cpSync(join(here, "dist"), join(stage, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith(".map"),
  });

  writeFileSync(
    join(stage, "package.json"),
    JSON.stringify({
      name: "comp-ai-device-agent",
      productName: NAME,
      version: flags.version ?? String(agent.version),
      description: String(agent.description),
      author: "Bubba AI, Inc.",
      main: "dist/index.cjs",
    }),
  );

  const config = builderConfig({
    assets: join(here, "assets"),
    output: join(here, "release"),
    electronVersion,
    signed: !flags.unsigned && platform !== Platform.LINUX,
  });

  const artifacts = await build({
    projectDir: stage,
    targets: platform.createTarget(flags.dir ? "dir" : null),
    config,
    publish: "never",
  });

  for (const artifact of artifacts) console.log(artifact);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
