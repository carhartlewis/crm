import { READ_PAGE_SCRIPT } from "@comp/core/evidence-capture";

/**
 * What runs inside a capture sandbox (ADR 0058, spec 6): the pinned agent-browser and Chrome the
 * base snapshot installs, and the script that opens, waits, reads and captures one page. The
 * script returns what it saw; `capture-outcome.ts` reads it and the agent's judge decides what
 * the page is (ADR 0061).
 */

/** The agent-browser the base installs; the same pin as `@agent-browser/sandbox`. */
export const AGENT_BROWSER_VERSION = "0.45.0";

/** The sandbox's runtime; the script uses only Node's standard library. */
export const RUNNER_RUNTIME = "node22";

/** Chromium's libraries on the sandbox's Amazon Linux, from `@agent-browser/sandbox`. */
export const CHROMIUM_PACKAGES = [
  "nss",
  "nss-tools",
  "nspr",
  "libxkbcommon",
  "atk",
  "at-spi2-atk",
  "at-spi2-core",
  "libXcomposite",
  "libXdamage",
  "libXrandr",
  "libXfixes",
  "libXcursor",
  "libXi",
  "libXtst",
  "libXScrnSaver",
  "libXext",
  "mesa-libgbm",
  "libdrm",
  "mesa-libGL",
  "mesa-libEGL",
  "cups-libs",
  "alsa-lib",
  "pango",
  "cairo",
  "gtk3",
  "dbus-libs",
] as const;

/** What the base build reaches: the package mirrors, npm and Chrome's downloads. No credential. */
export const BASE_HOSTS = [
  "cdn.amazonlinux.com",
  "*.amazonaws.com",
  "registry.npmjs.org",
  "storage.googleapis.com",
  "googlechromelabs.github.io",
] as const;

/** The base's setup, in order. */
export const BASE_SETUP = [
  {
    name: "chromium libraries",
    sudo: true,
    script: `dnf clean all && dnf install -y --skip-broken -- ${CHROMIUM_PACKAGES.join(" ")} && ldconfig`,
  },
  {
    name: "agent-browser",
    sudo: true,
    script: `npm install -g agent-browser@${AGENT_BROWSER_VERSION}`,
  },
  { name: "chrome", sudo: false, script: "agent-browser install" },
] as const;

/** Where the script and its files live in the sandbox. */
export const RUNNER_DIR = "/tmp/comp-capture";

export const RUNNER_PATHS = {
  script: `${RUNNER_DIR}/capture.mjs`,
  input: `${RUNNER_DIR}/input.json`,
  state: `${RUNNER_DIR}/state.json`,
  result: `${RUNNER_DIR}/result.json`,
  png: `${RUNNER_DIR}/capture.png`,
  stateOut: `${RUNNER_DIR}/state-out.json`,
} as const;

/**
 * The script the sandbox runs. It reads `input.json` (the page and the text to wait for) and
 * `state.json` (the cookies), and writes `result.json`, the PNG and the cookies it ended with.
 * `result.json` carries the page's reading for the agent's judge (ADR 0061) and the SHA-256 of
 * its whole text; the API keeps only the hash.
 */
export const CAPTURE_SCRIPT = `import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const paths = ${JSON.stringify(RUNNER_PATHS)};
const input = JSON.parse(readFileSync(paths.input, "utf8"));

function browser(...args) {
  const out = execFileSync("agent-browser", ["--session", "capture", "--json", ...args], {
    encoding: "utf8",
    timeout: 60000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = JSON.parse(out);
  if (parsed.success === false) throw new Error(String(parsed.error || "failed"));
  return parsed.data || {};
}

function finish(result) {
  writeFileSync(paths.result, JSON.stringify(result));
  process.exit(0);
}

try {
  browser("open", "about:blank");
  browser("state", "load", paths.state);
  browser("set", "viewport", "1440", "900");
  browser("open", input.url);
} catch (error) {
  finish({ ok: false, stage: "open", error: String(error && error.message || error).slice(0, 300) });
}

try { browser("wait", "2500"); } catch {}

if (input.expectText) {
  try { browser("wait", "--text", input.expectText); } catch {}
}

try {
  const url = String(browser("get", "url").url || "");
  const title = String(browser("get", "title").title || "");
  const page = JSON.parse(String(browser("eval", "JSON.stringify({ w: innerWidth, h: innerHeight, s: devicePixelRatio, ua: navigator.userAgent, text: document.body ? document.body.innerText : '' })").result || "{}"));
  const text = String(page.text || "");
  let reading = { text: "", labels: "" };
  try { reading = JSON.parse(String(browser("eval", ${JSON.stringify(READ_PAGE_SCRIPT)}).result || "{}")); } catch {}
  const capturedAt = new Date().toISOString();
  browser("screenshot", ...(input.fullPage ? ["--full"] : []), paths.png);
  try { browser("state", "save", paths.stateOut); } catch {}
  finish({
    ok: true,
    url,
    title,
    capturedAt,
    viewport: { width: Math.round(page.w || 1440), height: Math.round(page.h || 900), deviceScale: Number(page.s || 1) },
    userAgent: String(page.ua || "").slice(0, 512),
    textSha256: text ? createHash("sha256").update(text).digest("hex") : null,
    reading: { text: String(reading.text || ""), labels: String(reading.labels || "") },
  });
} catch (error) {
  finish({ ok: false, stage: "capture", error: String(error && error.message || error).slice(0, 300) });
}
`;
