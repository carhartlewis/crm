/*
 * The agent's browser steps (ADR 0052): one call runs up to ten agent-browser commands in order,
 * stops at the first failure, and answers with each step's result and, when the page may have
 * changed, the page as it is now. This file is copied into the sandbox as `browser/steps.ts`, so
 * it imports nothing.
 */

/** At most this many steps in one browser call. */
export const BROWSER_MAX_STEPS = 10;

/** The page shown after a call is cut to this many characters. */
export const PAGE_TEXT_LIMIT = 15_000;

/**
 * How long the page may take to go quiet before it's read. A click's navigation or a form's
 * answer usually lands within it; pages that poll never go quiet and wait the whole time.
 */
export const PAGE_SETTLE_MS = 1500;

/** What a failed command says when agent-browser gives no reason. */
export const BROWSER_ACTION_FAILED = "Browser action failed. Refresh the page and try again.";

/**
 * The person and the agent share the browser: neither locks it. When the agent's tab lands on a
 * sign-in page, the browser call waits for the person to sign in there, checking the tab's
 * address this often, for at most `SIGNIN_WAIT_MS`.
 */
export const SIGNIN_CHECK_MS = 2000;

export const SIGNIN_WAIT_MS = 10 * 60_000;

/** Starts the worker's line that says the agent's tab is on a sign-in page (the address follows). */
export const SIGNIN_MARKER = "COMP_SIGNIN ";

/** The internal step the browser tool sends to wait for a sign-in; the model never writes it. */
export const AWAIT_SIGNIN = "await-signin";

/**
 * Hosts whose pages ask someone to sign in, as `host` or `host/path-prefix`. A page on one, or on a
 * site's own `/login`-style path, is a sign-in page.
 */
export const SIGN_IN_HOSTS = [
  "accounts.google.com",
  "login.microsoftonline.com",
  "login.live.com",
  "github.com/login",
  "github.com/session",
  "signin.aws.amazon.com",
  "signin.aws",
  "id.atlassian.com",
  "slack.com/signin",
] as const;

const SIGN_IN_PATHS =
  /\/(?:login|signin|sign-in|sign_in|sso|auth\/login|oauth2?\/authorize)(?:[/?#]|$)/i;

/** Whether a page address is a sign-in page: an identity provider's, or a site's own `/login`. */
export function isSignInPage(address: string) {
  let url: URL;

  try {
    url = new URL(address);
  } catch {
    return false;
  }

  const host = url.hostname.toLowerCase();
  const hostPath = `${host}${url.pathname}`.toLowerCase();

  if (
    SIGN_IN_HOSTS.some((entry) =>
      entry.includes("/") ? hostPath.startsWith(entry) : host === entry,
    )
  )
    return true;

  return SIGN_IN_PATHS.test(url.pathname);
}

/**
 * Whether the person has signed in: the agent's tab left the sign-in page it was on for a page
 * that asks no sign-in.
 */
export const signedIn = (startUrl: string, currentUrl: string) =>
  currentUrl !== "" && currentUrl !== startUrl && !isSignInPage(currentUrl);

/** The agent-browser commands the agent may run. */
export const BROWSER_ACTIONS = [
  "open",
  "snapshot",
  "read",
  "get",
  "click",
  "dblclick",
  "fill",
  "type",
  "press",
  "select",
  "check",
  "uncheck",
  "hover",
  "scroll",
  "scrollintoview",
  "wait",
  "tab",
  "back",
  "forward",
  "reload",
  "eval",
  "upload",
  "download",
  "screenshot",
  "capture",
  "find",
  "focus",
  "drag",
  "frame",
  "dialog",
  "keyboard",
  "mouse",
] as const;

const pageChanging = new Set([
  "open",
  "click",
  "dblclick",
  "press",
  "select",
  "check",
  "uncheck",
  "back",
  "forward",
  "reload",
  "drag",
  "upload",
  "dialog",
  "frame",
]);

const findActions = new Set(["click", "dblclick", "check", "uncheck", "select"]);

/** Commands whose own output is what the agent asked for. */
const reading = new Set(["snapshot", "get", "read", "screenshot", "capture", "eval"]);

/**
 * A `capture` step's answer starts with this, then base64url JSON of what the worker captured.
 * The browser tool turns it into the capture's id before the agent reads it (ADR 0058).
 */
export const CAPTURE_MARKER = "COMP_CAPTURE ";

/**
 * Page scripts for a full-page capture of a page whose list scrolls inside its own panel, as
 * consoles such as Google Admin do: a full-page screenshot sees only the document, so it would
 * stop at the panel's first screen. `EXPAND_SCROLLERS` lets every such panel, and the boxes that
 * clip it, grow to their content's height, so the whole list is part of the page; the stamped
 * PDF splits the tall capture into pages. `RESTORE_SCROLLERS` puts their styles back. Each
 * answers with how many panels it changed.
 */
export const EXPAND_SCROLLERS = `(() => {
  const saved = (window.__compExpanded = window.__compExpanded || []);
  const keep = (el) => { if (!saved.some((s) => s.el === el)) saved.push({ el, style: el.getAttribute("style") }); };
  const open = (el) => { keep(el); el.style.setProperty("height", "auto", "important"); el.style.setProperty("max-height", "none", "important"); el.style.setProperty("overflow", "visible", "important"); };
  let panels = 0;
  for (const el of document.querySelectorAll("body *")) {
    const css = getComputedStyle(el);
    if (!/(auto|scroll)/.test(css.overflowY) || el.clientHeight < 150 || el.scrollHeight <= el.clientHeight + 20) continue;
    panels++;
    open(el);
    for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const upCss = getComputedStyle(up);
      if (upCss.overflowY !== "visible" || upCss.height.endsWith("px") || upCss.position === "fixed") open(up);
      if (upCss.position === "fixed") up.style.setProperty("position", "absolute", "important");
    }
  }
  return panels;
})()`;

export const RESTORE_SCROLLERS = `(() => {
  const saved = window.__compExpanded || [];
  for (const { el, style } of saved.reverse()) style === null ? el.removeAttribute("style") : el.setAttribute("style", style);
  window.__compExpanded = [];
  return saved.length;
})()`;

/** What a `capture` step asks for, or why its arguments are wrong. */
export type CaptureRequest =
  | {
      readonly ok: true;
      /** The whole scroll height; `viewport` captures only what is visible. */
      readonly fullPage: boolean;
      /** The evidence item the agent means it for. */
      readonly evidenceId: string | null;
    }
  | { readonly ok: false; readonly message: string };

const EVIDENCE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The arguments of a `capture` step, after the action: `viewport` or `full`, and
 * `--evidence <id>`.
 */
export function captureRequest(args: readonly string[]): CaptureRequest {
  let fullPage = true;
  let evidenceId: string | null = null;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";

    if (arg === "viewport") fullPage = false;
    else if (arg === "full") fullPage = true;
    else if (arg === "--evidence") {
      const id = args[index + 1] ?? "";

      if (!EVIDENCE_ID.test(id))
        return { ok: false, message: "--evidence takes an evidence item id, such as evd_…" };

      evidenceId = id;
      index++;
    } else
      return {
        ok: false,
        message: `capture takes 'viewport', 'full' and '--evidence <id>', not '${arg}'.`,
      };
  }

  return { ok: true, fullPage, evidenceId };
}

/**
 * What the pane shows the agent doing (ADR 0065). The same kinds as `browserActivity` in
 * `browser-stream.ts`, written out here because this file imports nothing.
 */
export type StepActivityKind = "shot" | "navigate" | "scroll" | "tab" | "wait";

/** What a step looks like in the pane: its kind and the chip's words. */
export interface StepActivity {
  readonly kind: StepActivityKind;
  readonly label: string;
  readonly fullPage?: boolean;
  readonly evidence?: boolean;
  readonly direction?: "up" | "down" | "left" | "right";
}

const directions = ["up", "down", "left", "right"] as const;

const isDirection = (word: string): word is (typeof directions)[number] =>
  directions.some((direction) => direction === word);

/** The host an `open` step goes to, with or without a scheme, or null when it has none. */
function openHost(address: string) {
  for (const candidate of [address, `https://${address}`]) {
    try {
      const host = new URL(candidate).hostname;

      if (host) return host.slice(0, 120);
    } catch {
      // Not an address as written: try it with a scheme.
    }
  }

  return null;
}

/**
 * What the pane shows for a step, or null for a step it shows only with the cursor (clicks,
 * typing) or not at all (reads). A tab step's words are a placeholder: the worker names the tab
 * from its listing once the step has run.
 */
export function stepActivity(args: readonly string[]): StepActivity | null {
  const [action, first] = args;

  switch (action) {
    case "screenshot": {
      const fullPage = args.includes("--full");

      return {
        kind: "shot",
        label: fullPage ? "Taking a full-page screenshot" : "Taking a screenshot",
        fullPage,
        evidence: false,
      };
    }

    case "capture": {
      const request = captureRequest(args.slice(1));

      // A capture with bad arguments fails before it shoots anything.
      if (!request.ok) return null;

      return {
        kind: "shot",
        label: request.fullPage ? "Capturing the whole page as evidence" : "Capturing evidence",
        fullPage: request.fullPage,
        evidence: true,
      };
    }

    case "open": {
      const host = first ? openHost(first) : null;

      return { kind: "navigate", label: host ? `Opening ${host}` : "Opening the page" };
    }

    case "back":
      return { kind: "navigate", label: "Going back" };

    case "forward":
      return { kind: "navigate", label: "Going forward" };

    case "reload":
      return { kind: "navigate", label: "Reloading the page" };

    case "scroll": {
      // agent-browser scrolls down when no direction is given.
      const direction = first ?? "down";

      return isDirection(direction)
        ? { kind: "scroll", label: `Scrolling ${direction}`, direction }
        : null;
    }

    case "wait":
      return { kind: "wait", label: "Waiting for the page" };

    case "tab":
      if (first === undefined || first === "list" || first === "keep") return null;

      if (first === "new") return { kind: "tab", label: "Opening a new tab" };

      if (first === "close") return { kind: "tab", label: "Closing the tab" };

      return { kind: "tab", label: "Switching tabs" };

    default:
      return null;
  }
}

/**
 * The chip's words once a step has ended, or null to keep its words. Only a shot has its own: a
 * screenshot is taken, a capture is saved as evidence, and either can fail.
 */
export function doneWords(
  kind: StepActivityKind,
  evidence = false,
  outcome: "done" | "failed" = "done",
): string | null {
  if (kind !== "shot") return null;

  if (outcome === "failed") return "Could not take the screenshot";

  return evidence ? "Saved as evidence" : "Screenshot taken";
}

/** How a browser call reads in the chat: the words of its first step the pane shows. */
export function callLabel(steps: readonly (readonly string[])[]) {
  for (const step of steps) {
    const activity = stepActivity(step);

    if (activity) return activity.label;
  }

  return "Using the browser";
}

/** Whether a step reads the page, so a change just before it must land first. */
export function readsPage(args: readonly string[]) {
  return args[0] !== undefined && reading.has(args[0]);
}

/** Whether a step can change what the page shows. */
export function changesPage(args: readonly string[]) {
  const [action, first] = args;

  if (action === "tab") return first !== undefined && first !== "list";

  if (action === "find") return args.some((arg) => findActions.has(arg));

  return action !== undefined && pageChanging.has(action);
}

/**
 * Whether the answer should end with the page: a step changed it, and the last step doesn't
 * already read it.
 */
export function needsPage(steps: readonly (readonly string[])[]) {
  const last = steps.at(-1) ?? [];
  const [action, first] = last;

  if (action === undefined || reading.has(action)) return false;

  if (action === "tab" && (first === undefined || first === "list")) return false;

  return steps.some(changesPage);
}

/** agent-browser's own reason for a failed command, without its launch notes. */
export function commandError(stderr: string, stdout: string) {
  const reason = (stderr.trim() ? stderr : stdout)
    .split("\n")
    .filter((line) => !line.startsWith("[agent-browser]"))
    .join("\n")
    .trim();

  return reason ? reason.slice(0, 2000) : BROWSER_ACTION_FAILED;
}

const END_OF_PAGE = "--- END_AGENT_BROWSER_PAGE_CONTENT";

/** Said before a page read while it was still loading. */
export const STILL_LOADING = `(Still loading after ${PAGE_SETTLE_MS / 1000} s, so it may change: wait for the result you expect before acting again.)`;

/**
 * The page as the agent reads it after a call: the snapshot, cut to size, with a warning when it
 * was still loading, so the agent waits for the result instead of acting again.
 */
export function pageText(snapshot: string, settled: boolean) {
  const page = cutPage(snapshot);

  return settled ? page : `${STILL_LOADING}\n${page}`;
}

/** A page snapshot cut to `limit` characters, keeping its closing content boundary. */
export function cutPage(text: string, limit = PAGE_TEXT_LIMIT) {
  const page = text.trim();

  if (page.length <= limit) return page;

  const lines = page.split("\n");
  const last = lines.at(-1) ?? "";
  const closing = last.startsWith(END_OF_PAGE) ? `\n${last}` : "";
  const head = page.slice(0, limit);

  return `${head.slice(0, head.lastIndexOf("\n"))}\n… (cut at ${limit} characters: snapshot ['-s', '<css selector>'] reads one part)${closing}`;
}

/** One step's outcome. */
export interface StepResult {
  readonly action: string;
  readonly output: string;
  readonly failed: boolean;
}

const staleRef = /Unknown ref|no longer loaded/i;

/** What the agent reads back from a call: each step's result, then the page when there is one. */
export function stepReport(results: readonly StepResult[], total: number, page: string | null) {
  const failed = results.find((result) => result.failed);

  const lines =
    total === 1
      ? results.map((result) => result.output || "Done")
      : results.map(
          (result, index) =>
            `${index + 1}. ${result.action}${result.failed ? " failed" : ""}: ${result.output || "Done"}`,
        );

  if (failed && results.length < total)
    lines.push(
      results.length + 1 === total
        ? `Step ${total} did not run.`
        : `Steps ${results.length + 1}–${total} did not run.`,
    );

  if (failed && page && staleRef.test(failed.output))
    lines.push("Refs change when the page changes: use the refs on the page below.");

  if (page) lines.push("", "The page now:", page);

  return lines.join("\n");
}
