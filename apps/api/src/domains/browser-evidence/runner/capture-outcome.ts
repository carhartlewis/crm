import {
  BrowserCookie,
  type CaptureFacts,
  decodeCaptureFacts,
  hostInSites,
  PageReading,
  reachableSites,
} from "@comp/core/evidence-capture";
import { Option, Result, Schema } from "effect";
import type { CaptureRunInput, CaptureRunOutcome, ObservedPage } from "../contracts.ts";

/**
 * What a capture saw, from what the sandbox's script (or a desktop app) wrote (ADR 0058): a page
 * that failed, or a page for the agent to judge (ADR 0061) with the capture it becomes if the
 * agent says it is ready. Pure: the runner and the desktop jobs share it.
 */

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
    reading: PageReading,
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

/** A run the browser finished, before the agent judged its page. */
export type ObservedRun =
  | Extract<CaptureRunOutcome, { ok: false }>
  | {
      readonly ok: true;
      readonly page: ObservedPage;
      /** The run's outcome if the agent judges the page ready. */
      readonly ready: Extract<CaptureRunOutcome, { ok: true }>;
    };

/**
 * What a run saw, from the script's result: a page that did not open or did not capture failed;
 * anything else is a page for the agent to judge (ADR 0061), with the capture it becomes if the
 * agent says it is ready.
 */
export function observedOf(
  input: Pick<CaptureRunInput, "sites" | "fullPage">,
  resultText: string | null,
  png: Uint8Array | null,
  stateText: string | null,
): ObservedRun {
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
    page: { url: result.url, title: result.title, reading: result.reading },
    ready: {
      ok: true,
      png,
      facts: facts.success satisfies CaptureFacts,
      cookies: cookiesAfter(stateText, input.sites) ?? [],
    },
  };
}
