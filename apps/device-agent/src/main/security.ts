import type { DevicePlatform } from "../shared/types.ts";

/**
 * The agent's Electron security policy (https://www.electronjs.org/docs/latest/tutorial/security),
 * free of Electron imports so it is unit-tested. `index.ts` applies it: the window shows only the
 * bundled renderer, every permission is denied, and only these URLs leave through the OS.
 */

/** The browser opens only https pages: the web app's enrolment page and help links. */
export function isAllowedExternal(url: string, packaged: boolean) {
  if (!URL.canParse(url)) return false;

  const { protocol, hostname } = new URL(url);

  // A dev build talks to the local web app over plain http.
  return protocol === "https:" || (!packaged && protocol === "http:" && hostname === "localhost");
}

/** The settings each platform's fixes may open, by scheme. */
const SETTINGS_SCHEMES: Readonly<Record<DevicePlatform, readonly string[]>> = {
  macos: ["x-apple.systempreferences:"],
  windows: ["ms-settings:"],
  linux: ["settings:"],
};

/** Whether a fix's URL opens system settings on this platform, and nothing else. */
export function isSettingsUrl(url: string, platform: DevicePlatform) {
  return URL.canParse(url) && SETTINGS_SCHEMES[platform].includes(new URL(url).protocol);
}

/**
 * The renderer is served from a privileged scheme of its own rather than `file://`, so the
 * packaged app keeps file URLs without extra privileges (`grantFileProtocolExtraPrivileges`).
 */
export const RENDERER_SCHEME = "comp-agent";

export const RENDERER_URL = `${RENDERER_SCHEME}://app/index.html`;

/** The window may only show the renderer's page. */
export function isRendererUrl(url: string) {
  if (!URL.canParse(url)) return false;

  const target = new URL(url);

  return `${target.protocol}//${target.host}${target.pathname}` === RENDERER_URL;
}

/**
 * The bundled file a renderer request names, inside `root`, or null for anything else: another
 * host, an encoded separator, or a path that climbs out of the bundle.
 */
export function rendererFile(url: string, root: string) {
  if (!URL.canParse(url)) return null;

  const target = new URL(url);

  if (target.protocol !== `${RENDERER_SCHEME}:` || target.host !== "app") return null;

  const path = target.pathname === "/" ? "/index.html" : target.pathname;

  if (!/^\/[A-Za-z0-9._-]+$/.test(path) || path.includes("..")) return null;

  return `${root.replace(/[\\/]+$/, "")}${path}`;
}

/** No page of the agent needs a permission: camera, notifications and the rest are denied. */
export const allowsPermission = (_permission: string) => false;

/** The renderer's CSP: its own scripts and styles, nothing from the network. */
export const RENDERER_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** The window's web preferences: isolated, sandboxed, no Node, no webviews. */
export function windowPreferences(preload: string) {
  return {
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false,
  } as const;
}
