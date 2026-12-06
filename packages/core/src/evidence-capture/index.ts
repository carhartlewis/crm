import { Schema } from "effect";

/**
 * Evidence captures and browser sign-ins (ADR 0058). Client-safe: the agent's browser tool, the
 * API, the desktop app and the web app share these shapes and rules.
 *
 * A capture is a page that trusted code captured: the browser tool from the browser it drives,
 * or the browser runner of a scheduled capture. The model never makes the file. The API hashes
 * what it received, keeps the original, writes a stamped PDF and a manifest, and asks a timestamp
 * authority for a token over the manifest's hash.
 */

/** The largest capture the API takes. */
export const CAPTURE_MAX_BYTES = 20 * 1024 * 1024;

/** The manifest format; a change that alters its fields raises it. */
export const CAPTURE_MANIFEST_VERSION = 1;

/** Who made a capture: the agent's browser in a chat, or a workflow's browser runner. */
export const CAPTURE_ORIGINS = ["chat", "workflow"] as const;

export type CaptureOrigin = (typeof CAPTURE_ORIGINS)[number];

const Hex64 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));

const IsoTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/),
);

/** What the capturer read from the browser itself, never from the model. */
export const CaptureFacts = Schema.Struct({
  /** The page's address when it was captured. */
  url: Text(4096),
  title: Text(500),
  /** The capturer's clock, in UTC. */
  capturedAt: IsoTime,
  /** The whole scroll height, not only the visible part. */
  fullPage: Schema.Boolean,
  viewport: Schema.Struct({
    width: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20000 })),
    height: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20000 })),
    deviceScale: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 10 })),
  }),
  userAgent: Text(512),
  /** SHA-256 of the page's visible text, so the image can be checked against what it showed. */
  textSha256: Schema.NullOr(Hex64),
});

export type CaptureFacts = typeof CaptureFacts.Type;

export const decodeCaptureFacts = Schema.decodeUnknownResult(CaptureFacts);

/** Who a capture acts for, and what made it. */
export interface CaptureActor {
  readonly kind: CaptureOrigin;
  /** The member the chat or the workflow run acts for. */
  readonly userId: string | null;
  /** The chat or the workflow run. */
  readonly originId: string | null;
  /** The workflow step, for a run. */
  readonly step?: string | null;
}

/** The record of what a capture is, kept beside its files and hashed for the timestamp. */
export interface CaptureManifest {
  readonly version: typeof CAPTURE_MANIFEST_VERSION;
  readonly id: string;
  readonly workspaceId: string;
  readonly evidenceId: string | null;
  readonly actor: CaptureActor;
  readonly facts: CaptureFacts;
  /** When the API received the bytes: Comp AI's clock. */
  readonly receivedAt: string;
  readonly sha256: { readonly original: string; readonly stamped: string };
  readonly files: { readonly original: string; readonly stamped: string };
}

/** A manifest value as `JSON.stringify` hands it to a replacer. */
type ManifestJson =
  | string
  | number
  | boolean
  | null
  | readonly ManifestJson[]
  | { readonly [key: string]: ManifestJson };

/** Orders an object's keys, so `JSON.stringify` writes them sorted. */
const byKey = (_key: string, entry: ManifestJson) =>
  entry !== null && Object.prototype.toString.call(entry) === "[object Object]"
    ? Object.fromEntries(Object.entries(entry).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : entry;

/**
 * A manifest as JSON with its keys sorted at every level and no spaces, so the same manifest
 * always hashes the same.
 */
export function canonicalJson(manifest: CaptureManifest): string {
  return JSON.stringify(manifest, byKey);
}

/** What a capture's actor is called on its stamp. */
export function actorLabel(actor: CaptureActor, memberName: string | null) {
  const who = memberName ?? "a member";

  return actor.kind === "workflow"
    ? `Workflow run ${actor.originId ?? ""} for ${who}`.replace(/\s+/g, " ").trim()
    : `Comp AI agent for ${who}`;
}

/** The lines the stamped PDF shows above the image, in order. */
export function stampLines(manifest: CaptureManifest, memberName: string | null) {
  return [
    `Captured ${manifest.facts.capturedAt.replace("T", " ").replace(/\.\d+Z$/, "Z")} (UTC) · received ${manifest.receivedAt.replace("T", " ").replace(/\.\d+Z$/, "Z")}`,
    `URL: ${manifest.facts.url}`,
    `Page title: ${manifest.facts.title || "(none)"}`,
    `By: ${actorLabel(manifest.actor, memberName)} · Capture ${manifest.id}`,
    `Original PNG SHA-256: ${manifest.sha256.original}`,
  ];
}

// ─── Browser sign-ins ─────────────────────────────────────────────────────────────────────────

export const BROWSER_SIGNIN_STATUSES = ["active", "needs_login", "paused"] as const;

export type BrowserSigninStatus = (typeof BROWSER_SIGNIN_STATUSES)[number];

/**
 * Where a sign-in's captures run: Comp AI's browser runner, or its owner's desktop app for a site
 * that binds a session to the device that signed in.
 */
export const BROWSER_SIGNIN_RUNNERS = ["sandbox", "desktop"] as const;

export type BrowserSigninRunner = (typeof BROWSER_SIGNIN_RUNNERS)[number];

/** The longest sign-in label. */
export const BROWSER_SIGNIN_LABEL_MAX = 120;

/** The longest account a sign-in names. */
export const BROWSER_SIGNIN_ACCOUNT_MAX = 200;

/** Why a sign-in's name can't be saved, or undefined when it can. The API and the form share it. */
export function browserSigninLabelProblem(value: string): string | undefined {
  const label = value.trim();

  if (label === "") return "Name the sign-in.";

  if (label.length > BROWSER_SIGNIN_LABEL_MAX)
    return `The name is at most ${BROWSER_SIGNIN_LABEL_MAX} characters.`;

  return undefined;
}

/** Why a sign-in's account can't be saved, or undefined when it can (it may be empty). */
export function browserSigninAccountProblem(value: string): string | undefined {
  return value.trim().length > BROWSER_SIGNIN_ACCOUNT_MAX
    ? `The account is at most ${BROWSER_SIGNIN_ACCOUNT_MAX} characters.`
    : undefined;
}

/** At most this many cookies in one sign-in. */
export const BROWSER_SIGNIN_COOKIES_MAX = 400;

/** One cookie of a sign-in, in the shape agent-browser's `state load` reads. */
export const BrowserCookie = Schema.Struct({
  name: Text(4096),
  value: Text(16384),
  domain: Text(255),
  path: Text(1024),
  /** Seconds since the epoch; -1 for a session cookie. */
  expires: Schema.Number,
  httpOnly: Schema.Boolean,
  secure: Schema.Boolean,
  sameSite: Schema.Literals(["Strict", "Lax", "None"]),
});

export type BrowserCookie = typeof BrowserCookie.Type;

export const BrowserCookies = Schema.Array(BrowserCookie).check(
  Schema.isMaxLength(BROWSER_SIGNIN_COOKIES_MAX),
);

/** Two-part public suffixes, so `acme.co.uk` is a site and `co.uk` is not. */
const SECOND_LEVEL = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.jp",
  "com.br",
  "co.in",
  "com.sg",
  "co.za",
  "com.mx",
]);

/** A host without its port, lower case, with no leading dot. Null when it isn't a host name. */
export function normalizeHost(host: string): string | null {
  const name = host.trim().toLowerCase().replace(/^\./, "").replace(/:\d+$/, "");

  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(name) ? name : null;
}

/** The site a host belongs to: `admin.google.com` → `google.com`, `a.acme.co.uk` → `acme.co.uk`. */
export function registrableDomain(host: string): string | null {
  const name = normalizeHost(host);

  if (!name) return null;

  const labels = name.split(".");
  const lastTwo = labels.slice(-2).join(".");
  const take = SECOND_LEVEL.has(lastTwo) ? 3 : 2;

  return labels.length < take ? null : labels.slice(-take).join(".");
}

/** Whether `host` is one of `sites` or under one. */
export function hostInSites(host: string, sites: readonly string[]) {
  const name = normalizeHost(host);

  return name !== null && sites.some((site) => name === site || name.endsWith(`.${site}`));
}

/**
 * The other sites a site's pages need to render: its fonts, scripts and sign-in. A scheduled
 * capture's sandbox reaches only its sign-in's sites and these.
 */
export const SITE_ASSET_SITES = new Map<string, readonly string[]>(
  Object.entries({
    "google.com": ["gstatic.com", "googleapis.com", "googleusercontent.com", "ggpht.com"],
    "microsoft.com": [
      "microsoftonline.com",
      "msauth.net",
      "msftauth.net",
      "office.com",
      "office.net",
      "azure.com",
      "azureedge.net",
      "live.com",
    ],
    "azure.com": ["microsoftonline.com", "msauth.net", "msftauth.net", "azureedge.net"],
    "office.com": ["microsoftonline.com", "msauth.net", "msftauth.net", "office.net"],
    "okta.com": ["oktacdn.com"],
    "github.com": ["githubassets.com", "githubusercontent.com"],
    "slack.com": ["slack-edge.com", "slack-imgs.com"],
    "atlassian.net": ["atlassian.com", "atl-paas.net"],
    "aws.amazon.com": ["awsstatic.com", "amazonaws.com", "signin.aws"],
    "amazon.com": ["awsstatic.com", "amazonaws.com", "signin.aws", "a2z.com"],
  }),
);

/** The sites a sign-in's runs may reach: its own and the ones their pages need. */
export function reachableSites(sites: readonly string[]) {
  return [
    ...new Set(sites.flatMap((site) => [site, ...(SITE_ASSET_SITES.get(site) ?? [])])),
  ].toSorted();
}

/** The sign-in page rule the browser shares. */
export { isSignInPage, SIGN_IN_HOSTS } from "../browser-steps.ts";

export {
  needsSignin,
  PAGE_LABELS_MAX,
  PAGE_TEXT_MAX,
  PAGE_VERDICTS,
  PageJudgeRequest,
  PageReading,
  pageReadingOf,
  PageVerdict,
  type PageVerdictKind,
  READ_PAGE_SCRIPT,
} from "./page-judge.ts";
