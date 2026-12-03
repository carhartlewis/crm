/*
 * `bun run dev`: opens the built app. On macOS it runs as "Comp AI.app", a copy of Electron's
 * bundle with our name, bundle id and icon, opened through Launch Services. macOS then shows it
 * as Comp AI (Dock, menu bar, System Settings) and checks privacy access such as Full Disk
 * Access against it. Started from a shell, macOS would check the terminal that ran `turbo dev`.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const NAME = "Comp AI";
const BUNDLE_ID = "ai.trycomp.desktop.dev";
const app = import.meta.dir;
const dev = join(app, ".dev");
const bundle = join(dev, `${NAME}.app`);
const electronPackage = createRequire(join(app, "package.json")).resolve("electron/package.json");
const electronDir = dirname(electronPackage);

const electron = join(
  electronDir,
  "dist",
  readFileSync(join(electronDir, "path.txt"), "utf8").trim(),
);

/** Variables the app reads, passed on explicitly in case Launch Services starts it without them. */
const passed = Object.entries(process.env).filter(
  ([name]) =>
    name.startsWith("COMP_") || name === "ELECTRON_ENABLE_LOGGING" || name === "NODE_OPTIONS",
);

/**
 * `open` hands its own environment to the app. Terminals inside Electron apps (T3 Code, VS Code)
 * set ELECTRON_RUN_AS_NODE, which would start the app as plain Node.
 */
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name !== "ELECTRON_RUN_AS_NODE"),
);

function run(command: string[]) {
  const result = Bun.spawnSync(command, { stdout: "ignore", stderr: "inherit" });

  if (!result.success) throw new Error(`${command[0]} failed`);
}

/**
 * Rebuilt only when Electron or the icon changes: each rebuild signs the copy again, and macOS
 * then asks for its privacy permissions again.
 */
function ensureBundle() {
  const icon = join(app, "assets", "icon.icns");
  const version = String(JSON.parse(readFileSync(electronPackage, "utf8")).version);

  const stamp = `${version} ${BUNDLE_ID} ${createHash("sha256")
    .update(readFileSync(icon))
    .digest("hex")}`;

  const stampFile = join(dev, "bundle.stamp");

  if (existsSync(bundle) && existsSync(stampFile) && readFileSync(stampFile, "utf8") === stamp)
    return;

  console.log(`Preparing ${NAME}.app (Electron ${version})…`);
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(dev, { recursive: true });
  // A copy-on-write clone on APFS: instant and takes no space.
  run(["cp", "-cR", join(electron, "..", "..", ".."), bundle]);
  const plist = join(bundle, "Contents", "Info.plist");

  const names: readonly (readonly [string, string])[] = [
    ["CFBundleName", NAME],
    ["CFBundleDisplayName", NAME],
    ["CFBundleIdentifier", BUNDLE_ID],
  ];

  for (const [key, value] of names) run(["plutil", "-replace", key, "-string", value, plist]);

  writeFileSync(join(bundle, "Contents", "Resources", "electron.icns"), readFileSync(icon));
  run(["codesign", "--force", "--deep", "--sign", "-", bundle]);
  run([
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    "-f",
    bundle,
  ]);
  writeFileSync(stampFile, stamp);
}

/** Quits a dev copy left running, so a new one starts with the new build. */
function stopApp() {
  Bun.spawnSync(["pkill", "-f", `${bundle}/Contents/MacOS/`]);
}

async function openOnMac() {
  ensureBundle();
  stopApp();
  console.log(`Opening ${bundle}`);
  console.log("Grant Full Disk Access to this app, not to your terminal.");
  const log = join(dev, "app.log");
  writeFileSync(log, "");

  const opened = Bun.spawn(
    [
      "open",
      "-W",
      "-n",
      "-a",
      bundle,
      "--stdout",
      log,
      "--stderr",
      log,
      ...passed.flatMap(([name, value]) => ["--env", `${name}=${value ?? ""}`]),
      "--args",
      app,
    ],
    { stdout: "inherit", stderr: "inherit", env: environment },
  );

  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      stopApp();
      process.exit(130);
    });

  // `open` gives the app a file for its output; show it here as it grows.
  let shown = 0;

  const follow = async () => {
    const size = statSync(log).size;

    if (size > shown) {
      process.stdout.write(await Bun.file(log).slice(shown, size).bytes());
      shown = size;
    }
  };

  const timer = setInterval(() => void follow(), 200);
  const code = await opened.exited;
  clearInterval(timer);
  await follow();
  process.exit(code);
}

if (process.platform === "darwin") await openOnMac();
else {
  const child = Bun.spawn([electron, app], {
    stdout: "inherit",
    stderr: "inherit",
    env: environment,
  });

  process.exit(await child.exited);
}
