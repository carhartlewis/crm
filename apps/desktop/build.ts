import { rm } from "node:fs/promises";
import { join } from "node:path";

const outdir = join(import.meta.dir, "dist");

/**
 * Release builds (`COMP_DESKTOP_RELEASE=1`, set by package.ts) bake in the origins the app loads:
 * a packaged app has no environment to read them from. Dev builds read COMP_WEB_URL and COMP_API_URL
 * at run time instead.
 */
function packagedUrl(name: "COMP_WEB_URL" | "COMP_API_URL") {
  if (process.env["COMP_DESKTOP_RELEASE"] !== "1") return "null";
  const url = URL.parse(process.env[name] ?? "");

  if (url?.protocol !== "https:") {
    console.error(`${name} must be the production https origin for a release build.`);
    process.exit(1);
  }

  return JSON.stringify(url.origin);
}

await rm(outdir, { recursive: true, force: true });

// Electron's main process and sandboxed preload both load CommonJS; workspace code and
// electron-updater are bundled in, so the packaged app ships no node_modules but the addon.
const result = await Bun.build({
  entrypoints: [join(import.meta.dir, "src/main.ts"), join(import.meta.dir, "src/preload.ts")],
  outdir,
  target: "node",
  format: "cjs",
  naming: "[name].cjs",
  // Native addons load from node_modules at runtime; they can't be bundled.
  external: ["electron", "macos-haptics"],
  define: {
    COMP_PACKAGED_WEB_URL: packagedUrl("COMP_WEB_URL"),
    COMP_PACKAGED_API_URL: packagedUrl("COMP_API_URL"),
  },
  sourcemap: "linked",
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
