import {
  BrowserCookie,
  type CaptureFacts,
  decodeCaptureFacts,
  hostInSites,
  isSignInPage,
  reachableSites,
} from "@comp/core/evidence-capture";
import { Option, Result, Schema } from "effect";
import type { CaptureRunInput, CaptureRunner, CaptureRunOutcome } from "./contracts.ts";

/**
 * The browser runner of scheduled captures (ADR 0058, spec 6). One Vercel Sandbox per capture,
 * started from a base snapshot with pinned agent-browser and Chrome. While it captures, the
 * sandbox reaches only the sign-in's sites and the sites their pages need (`reachableSites`), and
 * no host after. The cookies go into the sandbox as a file and never into a log or a command
 * line. The script in the sandbox can only open, wait, read and capture; it returns what it saw,
 * and `outcomeOf` decides here whether that is a capture, a lost sign-in or a changed page.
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
const DIR = "/tmp/comp-capture";

export const RUNNER_PATHS = {
  script: `${DIR}/capture.mjs`,
  input: `${DIR}/input.json`,
  state: `${DIR}/state.json`,
  result: `${DIR}/result.json`,
  png: `${DIR}/capture.png`,
  stateOut: `${DIR}/state-out.json`,
} as const;

/**
 * The script the sandbox runs. It reads `input.json` (the page, the text to wait for, the account)
 * and `state.json` (the cookies), and writes `result.json`, the PNG and the cookies it ended with.
 * The page's text never leaves the sandbox: only its SHA-256 and whether it shows the expected
 * text and account.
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
  const shows = (value) => !value || text.toLowerCase().includes(String(value).toLowerCase());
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
    showsExpected: shows(input.expectText),
    showsAccount: shows(input.account),
  });
} catch (error) {
  finish({ ok: false, stage: "capture", error: String(error && error.message || error).slice(0, 300) });
}
`;

/** What the script wrote to `result.json`. */
const ScriptResult = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    url: Schema.String,
    title: Schema.String,
    capturedAt: Schema.String,
    viewport: Schema.Struct({
      width: Schema.Number,
      height: Schema.Number,
      deviceScale: Schema.Number,
    }),
    userAgent: Schema.String,
    textSha256: Schema.NullOr(Schema.String),
    showsExpected: Schema.Boolean,
    showsAccount: Schema.Boolean,
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    stage: Schema.Literals(["open", "capture"]),
    error: Schema.String,
  }),
]);

export type ScriptResult = typeof ScriptResult.Type;

const decodeScriptResult = Schema.decodeUnknownResult(Schema.fromJsonString(ScriptResult));

const decodeCookie = Schema.decodeUnknownOption(BrowserCookie);

const decodeCookies = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Struct({ cookies: Schema.Array(Schema.Unknown) })),
);

/** The network a capture's sandbox has: each reachable site and its subdomains. */
export function captureNetwork(sites: readonly string[]) {
  return { allow: reachableSites(sites).flatMap((site) => [site, `*.${site}`]) };
}

/** The `state.json` agent-browser loads: the cookies, no local storage. */
export function stateFile(cookies: readonly BrowserCookie[]) {
  return JSON.stringify({ cookies, origins: [] });
}

/** The cookies a run ended with, kept only on the sign-in's sites; null when unreadable. */
export function cookiesAfter(
  text: string | null,
  sites: readonly string[],
): readonly BrowserCookie[] | null {
  if (!text) return null;

  const parsed = decodeCookies(text);

  if (Result.isFailure(parsed)) return null;

  return parsed.success.cookies.flatMap((entry) =>
    Option.match(decodeCookie(entry), {
      onNone: () => [],
      onSome: (cookie) => (hostInSites(cookie.domain, sites) ? [cookie] : []),
    }),
  );
}

/**
 * What a run was, from what the script saw: a sign-in page or a page off the sign-in's sites, or
 * a page without the expected account, means the sign-in is lost; the right page without the
 * expected text means the page changed.
 */
export function outcomeOf(
  input: Pick<CaptureRunInput, "sites" | "expectText" | "account" | "fullPage">,
  resultText: string | null,
  png: Uint8Array | null,
  stateText: string | null,
): CaptureRunOutcome {
  const decoded = resultText ? decodeScriptResult(resultText) : null;

  if (!decoded || Result.isFailure(decoded))
    return { ok: false, failure: "page_failed", message: "The browser did not finish the page." };

  const result = decoded.success;

  if (!result.ok)
    return {
      ok: false,
      failure: "page_failed",
      message:
        result.stage === "open"
          ? `The page did not open: ${result.error}`
          : `The page could not be captured: ${result.error}`,
    };

  let host = "";

  try {
    host = new URL(result.url).hostname;
  } catch {
    host = "";
  }

  if (isSignInPage(result.url) || !hostInSites(host, input.sites))
    return {
      ok: false,
      failure: "signin_lost",
      message: `The page asked to sign in (${host || "no address"}).`,
    };

  if (input.account && !result.showsAccount)
    return {
      ok: false,
      failure: "signin_lost",
      message: `The page does not show ${input.account} as signed in.`,
    };

  if (input.expectText && !result.showsExpected)
    return {
      ok: false,
      failure: "recipe_stale",
      message: `The page never showed "${input.expectText}". It may have changed.`,
    };

  if (!png || png.byteLength === 0)
    return { ok: false, failure: "page_failed", message: "The capture is empty." };

  const facts = decodeCaptureFacts({
    url: result.url.slice(0, 4096),
    title: result.title.slice(0, 500),
    capturedAt: result.capturedAt,
    fullPage: input.fullPage,
    viewport: {
      width: Math.max(1, Math.min(20000, Math.round(result.viewport.width))),
      height: Math.max(1, Math.min(20000, Math.round(result.viewport.height))),
      deviceScale: Math.max(0.1, Math.min(10, result.viewport.deviceScale)),
    },
    userAgent: result.userAgent.slice(0, 512),
    textSha256: result.textSha256,
  });

  if (Result.isFailure(facts))
    return { ok: false, failure: "page_failed", message: "The capture's details did not read." };

  return {
    ok: true,
    png,
    facts: facts.success satisfies CaptureFacts,
    cookies: cookiesAfter(stateText, input.sites) ?? [],
  };
}

// ─── The sandbox ──────────────────────────────────────────────────────────────────────────────

export type RunnerNetwork = "deny-all" | { readonly allow: readonly string[] };

/** The slice of `@vercel/sandbox` the runner uses; tests pass a fake. */
export interface RunnerSandbox {
  writeFiles(
    files: readonly { readonly path: string; readonly content: Uint8Array }[],
  ): Promise<void>;
  runCommand(command: {
    readonly cmd: string;
    readonly args: readonly string[];
    readonly sudo?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly exitCode: number | null }>;
  readFile(path: string): Promise<Uint8Array | null>;
  updateNetworkPolicy(policy: RunnerNetwork): Promise<void>;
  snapshot(expirationMs: number): Promise<string>;
  stop(): Promise<void>;
}

export interface RunnerSdk {
  create(params: {
    readonly runtime?: string;
    readonly snapshotId?: string;
    readonly timeoutMs: number;
    readonly network: RunnerNetwork;
  }): Promise<RunnerSandbox>;
}

export interface SandboxRunnerConfig {
  readonly sdk: RunnerSdk;
  /** Where the base snapshot's id lives between runs (Redis). */
  readonly snapshots: {
    readonly get: (name: string) => Promise<string | null>;
    readonly set: (name: string, snapshotId: string, ttlSeconds: number) => Promise<void>;
  };
  readonly region: string;
}

const MINUTE_MS = 60_000;

/** A capture sandbox's lifetime. */
export const RUN_TIMEOUT_MS = 5 * MINUTE_MS;

const BUILD_TIMEOUT_MS = 20 * MINUTE_MS;

const BASE_TTL_MS = 14 * 24 * 60 * MINUTE_MS;

const MAX_PNG_BYTES = 20 * 1024 * 1024;

const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null);

const encode = (value: string) => new TextEncoder().encode(value);

export function createSandboxCaptureRunner(config: SandboxRunnerConfig): CaptureRunner {
  const baseName = `browser-capture:${config.region}:${AGENT_BROWSER_VERSION}`;

  async function buildBase() {
    const sandbox = await config.sdk.create({
      runtime: RUNNER_RUNTIME,
      timeoutMs: BUILD_TIMEOUT_MS,
      network: { allow: BASE_HOSTS },
    });

    try {
      for (const step of BASE_SETUP) {
        // oxlint-disable-next-line no-await-in-loop -- each step needs the one before.
        const result = await sandbox.runCommand({
          cmd: "bash",
          args: ["-c", step.script],
          sudo: step.sudo,
          signal: AbortSignal.timeout(BUILD_TIMEOUT_MS),
        });

        if (result.exitCode !== 0) throw new Error(`The capture base step "${step.name}" failed.`);
      }

      await sandbox.updateNetworkPolicy("deny-all");

      const snapshotId = await sandbox.snapshot(BASE_TTL_MS);

      await config.snapshots.set(baseName, snapshotId, Math.floor(BASE_TTL_MS / 1000) - 3600);

      return snapshotId;
    } catch (cause) {
      await sandbox.stop().catch(() => undefined);

      throw cause;
    }
  }

  return {
    run: async (input) => {
      let snapshotId: string;

      try {
        snapshotId = (await config.snapshots.get(baseName)) ?? (await buildBase());
      } catch {
        return {
          ok: false,
          failure: "runner_unavailable",
          message: "The capture browser could not be set up.",
        };
      }

      const sandbox = await config.sdk.create({
        snapshotId,
        timeoutMs: RUN_TIMEOUT_MS,
        network: captureNetwork(input.sites),
      });

      try {
        await sandbox.runCommand({ cmd: "mkdir", args: ["-p", DIR] });
        await sandbox.writeFiles([
          { path: RUNNER_PATHS.script, content: encode(CAPTURE_SCRIPT) },
          {
            path: RUNNER_PATHS.input,
            content: encode(
              JSON.stringify({
                url: input.url,
                expectText: input.expectText ?? null,
                account: input.account ?? null,
                fullPage: input.fullPage,
              }),
            ),
          },
          { path: RUNNER_PATHS.state, content: encode(stateFile(input.cookies)) },
        ]);

        const signal = AbortSignal.any([
          AbortSignal.timeout(RUN_TIMEOUT_MS - MINUTE_MS),
          ...(input.signal ? [input.signal] : []),
        ]);

        await sandbox.runCommand({ cmd: "node", args: [RUNNER_PATHS.script], signal });

        // After the capture the sandbox reaches no host; the API reads what it wrote.
        await sandbox.updateNetworkPolicy("deny-all");

        const png = await sandbox.readFile(RUNNER_PATHS.png);

        return outcomeOf(
          input,
          text(await sandbox.readFile(RUNNER_PATHS.result)),
          png && png.byteLength <= MAX_PNG_BYTES ? png : null,
          text(await sandbox.readFile(RUNNER_PATHS.stateOut)),
        );
      } catch {
        return { ok: false, failure: "page_failed", message: "The capture browser stopped." };
      } finally {
        await sandbox.stop().catch(() => undefined);
      }
    },
  };
}

/** Without sandbox credentials every run fails the same way. */
export const unavailableCaptureRunner: CaptureRunner = {
  run: async () => ({
    ok: false,
    failure: "runner_unavailable",
    message: "Scheduled captures need sandbox credentials on this server.",
  }),
};

/** A runner for tests and dev: each run takes the next outcome and records its input. */
export function createFixtureCaptureRunner(outcomes: readonly CaptureRunOutcome[]) {
  const queue = [...outcomes];
  const runs: CaptureRunInput[] = [];

  return {
    runs,
    run: async (input: CaptureRunInput): Promise<CaptureRunOutcome> => {
      runs.push(input);

      return (
        queue.shift() ?? {
          ok: false,
          failure: "runner_unavailable",
          message: "The fixture runner has no outcome left.",
        }
      );
    },
  } satisfies CaptureRunner & { readonly runs: CaptureRunInput[] };
}
