/*
 * `bun dmg-background.ts`: redraws assets/dmg-background.png and its @2x copy, the DMG window's
 * art, in headless Chrome (WebGL for the Paper shader). Run it after changing assets/dmg/; the
 * PNGs are committed, so packaging needs no browser.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HEIGHT, SCALE, WIDTH } from "./assets/dmg/layout.ts";

const CHROME =
  process.env["CHROME_PATH"] ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const assets = join(import.meta.dir, "assets");
const work = mkdtempSync(join(tmpdir(), "comp-dmg-"));

try {
  const built = await Bun.build({
    entrypoints: [join(assets, "dmg", "page.ts")],
    target: "browser",
    minify: true,
  });

  if (!built.success || !built.outputs[0]) {
    for (const log of built.logs) console.error(log);
    process.exit(1);
  }

  const script = await built.outputs[0].text();
  const page = join(work, "index.html");

  writeFileSync(
    page,
    `<!doctype html><html><body style="margin:0"><script type="module">${script}</script></body></html>`,
  );

  const chrome = Bun.spawnSync(
    [
      CHROME,
      "--headless=new",
      "--disable-gpu-sandbox",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      `--window-size=${WIDTH},${HEIGHT}`,
      "--virtual-time-budget=10000",
      "--dump-dom",
      `file://${page}`,
    ],
    { stdout: "pipe", stderr: "ignore" },
  );

  const dom = chrome.stdout.toString();
  const error = /<pre id="error">([^<]*)<\/pre>/.exec(dom)?.[1];

  if (error) throw new Error(`The page failed: ${error}`);

  const png = /<pre id="out">data:image\/png;base64,([^<]+)<\/pre>/.exec(dom)?.[1];

  if (!png) throw new Error("Chrome returned no image. Is Google Chrome installed (CHROME_PATH)?");

  const retina = join(assets, "dmg-background@2x.png");
  writeFileSync(retina, Buffer.from(png, "base64"));

  // The 1x copy, downscaled with macOS's sips.
  const standard = join(assets, "dmg-background.png");

  const sips = Bun.spawnSync(
    ["sips", "-z", String(HEIGHT), String(WIDTH), retina, "--out", standard],
    { stdout: "ignore", stderr: "inherit" },
  );

  if (!sips.success) throw new Error("sips failed to write the 1x background");

  console.log(`Wrote ${standard} and its @${SCALE}x copy`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
