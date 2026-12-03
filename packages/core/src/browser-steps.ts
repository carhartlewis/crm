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

/** The agent's refusal while the person has the browser. */
export const USER_HAS_CONTROL = "The user has control. Their next message gives it back to you.";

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
const reading = new Set(["snapshot", "get", "read", "screenshot", "eval"]);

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
