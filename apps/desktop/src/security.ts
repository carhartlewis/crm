/**
 * Electron security policy (https://www.electronjs.org/docs/latest/tutorial/security), kept
 * free of Electron imports so it is unit-tested. `main.ts` applies it to every web contents.
 */

/** Only these leave the app, and only through the OS (`shell.openExternal`). */
const EXTERNAL_PROTOCOLS = new Set(["https:", "mailto:"]);

export function isAllowedExternal(url: string) {
  return URL.canParse(url) && EXTERNAL_PROTOCOLS.has(new URL(url).protocol);
}

/** The renderer may only ever show the app's own origin. */
export function isAppUrl(url: string, appOrigin: string) {
  return URL.canParse(url) && new URL(url).origin === appOrigin;
}

/**
 * Whether IPC came from the app's own top-level frame (Electron security checklist): never a subframe, a webview or
 * another origin. `frame` is the sender's frame, `mainFrame` its window's top-level frame.
 */
export function isTrustedSender<Frame extends { readonly url: string }>(
  sender: { readonly frame: Frame | null; readonly mainFrame: Frame },
  appOrigin: string,
) {
  return (
    sender.frame !== null &&
    sender.frame === sender.mainFrame &&
    isAppUrl(sender.frame.url, appOrigin)
  );
}

/** Permissions the app's own pages get: copy buttons, and notifications when a chat needs you. */
const APP_PERMISSIONS = new Set(["clipboard-sanitized-write", "notifications"]);

/** Every other permission, and every permission for another origin, is denied. */
export function allowsPermission(permission: string, url: string, appOrigin: string) {
  return APP_PERMISSIONS.has(permission) && isAppUrl(url, appOrigin);
}

/**
 * CSP for the app origin. Dev allows inline scripts for the Bun dev server's injected
 * bootstrap and blob scripts for hot updates. Packaged builds load only same-origin scripts.
 */
export function contentSecurityPolicy(dev: boolean) {
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval' lets the Markdown renderer (@pierre/words) compile its WebAssembly. It
    // allows WebAssembly compilation only, not eval() or new Function().
    dev
      ? "script-src 'self' blob: 'unsafe-inline' 'wasm-unsafe-eval'"
      : "script-src 'self' 'wasm-unsafe-eval'",
    // React `style` props and Base UI positioning set inline styles.
    "style-src 'self' 'unsafe-inline'",
    // Stored images (avatars, workspace logos): Vercel Blob, or the local RustFS container in dev.
    dev
      ? "img-src 'self' data: blob: https://*.public.blob.vercel-storage.com http://127.0.0.1:59000"
      : "img-src 'self' data: blob: https://*.public.blob.vercel-storage.com",
    "font-src 'self'",
    dev ? "connect-src 'self' ws://localhost:* wss://localhost:*" : "connect-src 'self'",
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The format of a chat browser's partition (ADR 0049): one per member and workspace. */
const BROWSER_PARTITION = /^persist:comp-browser-[a-f0-9]{16}$/;

/** What a chat browser's webview may show: web pages, and the blank page tabs start on. */
export function isBrowsable(url: string) {
  if (url === "about:blank") return true;

  return URL.canParse(url) && ["http:", "https:"].includes(new URL(url).protocol);
}

/** The webview preferences and parameters main sees before a webview attaches. */
export interface WebviewAttach {
  webPreferences: {
    preload?: string | undefined;
    nodeIntegration?: boolean;
    nodeIntegrationInSubFrames?: boolean;
    nodeIntegrationInWorker?: boolean;
    contextIsolation?: boolean;
    sandbox?: boolean;
    webSecurity?: boolean;
    allowRunningInsecureContent?: boolean;
    webviewTag?: boolean;
    experimentalFeatures?: boolean;
    backgroundThrottling?: boolean;
    javascript?: boolean;
    partition?: string | undefined;
  };
  params: Record<string, string>;
}

/**
 * Hardens a chat browser's webview before it attaches (ADR 0049), or refuses it: only our
 * partition, only web pages, never Node, a preload or nested webviews, always sandboxed and
 * isolated. Whatever the page asked for, these win. Popups stay allowed: main's window open
 * handler turns each into a tab of the same chat and never opens a window.
 */
export function hardenWebview({ webPreferences, params }: WebviewAttach) {
  const partition = params["partition"] ?? "";

  if (!BROWSER_PARTITION.test(partition) || !isBrowsable(params["src"] ?? "about:blank"))
    return false;

  delete webPreferences.preload;
  delete params["preload"];
  delete params["nodeintegration"];
  delete params["nodeintegrationinsubframes"];
  delete params["webpreferences"];
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.nodeIntegrationInWorker = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.webviewTag = false;
  webPreferences.experimentalFeatures = false;
  // A tab the agent drives keeps running while the person looks at another (ADR 0049).
  webPreferences.backgroundThrottling = false;
  webPreferences.partition = partition;

  return true;
}

/**
 * Permissions Chrome grants every site without asking, by the names Electron's handlers get
 * (`clipboard-write` arrives as `clipboard-sanitized-write`, the motion sensors as `sensors`).
 * Electron answers a check only with granted or denied, never "prompt", so denying these too
 * would make a chat browser the one Chrome that refuses them (ADR 0050).
 */
const CHROME_DEFAULT_PERMISSIONS = new Set([
  "clipboard-sanitized-write",
  "background-sync",
  "background-fetch",
  "sensors",
  "payment-handler",
  "screen-wake-lock",
]);

/** A chat browser's answer to a permission check or request: Chrome's defaults, else denied. */
export const allowsBrowserPermission = (permission: string) =>
  CHROME_DEFAULT_PERMISSIONS.has(permission);

const GECKO = "(KHTML, like Gecko)";

/**
 * The user agent a chat browser sends: Chrome's tokens only. Anything else after the engine
 * (Electron, the app under whatever name Electron gives it) marks the browser as embedded to bot
 * checks.
 */
export function browserUserAgent(agent: string) {
  const end = agent.indexOf(GECKO) + GECKO.length;

  if (end < GECKO.length) return agent;
  const tokens = agent.slice(end).match(/\b(?:Chrome\/\S+|Mobile|Safari\/\S+)/g) ?? [];

  return [agent.slice(0, end), ...tokens].join(" ");
}
