import { rm } from "node:fs/promises";
import { join } from "node:path";

const outdir = join(import.meta.dir, "dist");

/**
 * Release builds (`COMP_DEVICE_AGENT_RELEASE=1`, set by package.ts) bake in the origins the agent
 * talks to: a packaged app has no environment to read them from. Dev builds read COMP_WEB_URL and
 * COMP_API_URL at run time instead.
 */
function packagedUrl(name: "COMP_WEB_URL" | "COMP_API_URL") {
  if (process.env["COMP_DEVICE_AGENT_RELEASE"] !== "1") return "null";

  const url = URL.parse(process.env[name] ?? "");

  if (url?.protocol !== "https:") {
    console.error(`${name} must be the production https origin for a release build.`);
    process.exit(1);
  }

  return JSON.stringify(url.origin);
}

await rm(outdir, { recursive: true, force: true });

// Electron's main process and the sandboxed preload load CommonJS. Workspace code and
// electron-updater are bundled in, so the packaged app ships no node_modules.
const main = await Bun.build({
  entrypoints: [
    join(import.meta.dir, "src/main/index.ts"),
    join(import.meta.dir, "src/preload.ts"),
  ],
  outdir,
  target: "node",
  format: "cjs",
  naming: "[name].cjs",
  external: ["electron"],
  define: {
    COMP_PACKAGED_WEB_URL: packagedUrl("COMP_WEB_URL"),
    COMP_PACKAGED_API_URL: packagedUrl("COMP_API_URL"),
  },
  sourcemap: "linked",
});

// The window: one HTML entry with its script and stylesheet, loaded from disk.
const renderer = await Bun.build({
  entrypoints: [join(import.meta.dir, "src/renderer/index.html")],
  outdir: join(outdir, "renderer"),
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});

for (const result of [main, renderer]) {
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}
