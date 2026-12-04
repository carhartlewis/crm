import { describe, expect, test } from "bun:test";
import {
  allowsBrowserPermission,
  browserUserAgent,
  hardenWebview,
  type WebviewAttach,
  isBrowsable,
  allowsPermission,
  contentSecurityPolicy,
  isAllowedExternal,
  isAppUrl,
  isTrustedSender,
} from "./security.ts";

describe("desktop security policy", () => {
  test("IPC, including the device checks bridge, comes only from the app's top-level frame", () => {
    const app = "https://app.trycomp.ai";
    const top = { url: `${app}/people` };

    expect(isTrustedSender({ frame: top, mainFrame: top }, app)).toBe(true);
    // A subframe on the app origin, another origin's top frame, or a frame already gone.
    expect(isTrustedSender({ frame: { url: `${app}/frame` }, mainFrame: top }, app)).toBe(false);

    const other = { url: "https://evil.example/people" };

    expect(isTrustedSender({ frame: other, mainFrame: other }, app)).toBe(false);
    expect(isTrustedSender({ frame: null, mainFrame: top }, app)).toBe(false);
  });

  test("only https and mailto links leave the app", () => {
    expect(isAllowedExternal("https://accounts.google.com/o/oauth2")).toBe(true);
    expect(isAllowedExternal("mailto:alice@example.com")).toBe(true);

    for (const url of [
      "http://example.com",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "smb://host/share",
      "not a url",
    ]) {
      expect(isAllowedExternal(url)).toBe(false);
    }
  });

  test("the window stays on the app origin", () => {
    expect(isAppUrl("http://localhost:3000/sign-in", "http://localhost:3000")).toBe(true);
    expect(isAppUrl("http://localhost:3001/api", "http://localhost:3000")).toBe(false);
    expect(isAppUrl("https://evil.example/", "http://localhost:3000")).toBe(false);
  });

  test("only the app may copy and notify; everything else is denied", () => {
    const app = "http://localhost:3000";

    expect(allowsPermission("notifications", "http://localhost:3000/chats/1", app)).toBe(true);
    expect(allowsPermission("clipboard-sanitized-write", app, app)).toBe(true);
    expect(allowsPermission("notifications", "https://evil.example/", app)).toBe(false);
    expect(allowsPermission("media", app, app)).toBe(false);
    expect(allowsPermission("geolocation", app, app)).toBe(false);
  });

  test("packaged builds forbid inline scripts and plugins", () => {
    const csp = contentSecurityPolicy(false);

    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("object-src 'none'");
    expect(contentSecurityPolicy(true)).toContain(
      "script-src 'self' blob: 'unsafe-inline' 'wasm-unsafe-eval'",
    );
  });

  test("images load only from the app and image storage", () => {
    expect(contentSecurityPolicy(false)).toContain(
      "img-src 'self' data: blob: https://*.public.blob.vercel-storage.com;",
    );
    expect(contentSecurityPolicy(true)).toContain("http://127.0.0.1:59000");
  });
});

describe("chat browser webviews (ADR 0049)", () => {
  const partition = "persist:comp-browser-0123456789abcdef";

  const attach = (params: Record<string, string>): WebviewAttach => ({
    webPreferences: {
      preload: "/evil.js",
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      webSecurity: false,
      webviewTag: true,
    },
    params: { partition, src: "https://example.com", ...params },
  });

  test("a webview is sandboxed and isolated, with no Node, preload or nested webviews", () => {
    const request = attach({ preload: "file:///evil.js", nodeintegration: "on", allowpopups: "" });

    expect(hardenWebview(request)).toBe(true);
    expect(request.webPreferences).toEqual({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      experimentalFeatures: false,
      backgroundThrottling: false,
      partition,
    });
    expect(request.params).toEqual({ partition, src: "https://example.com", allowpopups: "" });
  });

  test("only our partition and web pages attach", () => {
    expect(hardenWebview(attach({ partition: "persist:main" }))).toBe(false);
    expect(hardenWebview(attach({ partition: "" }))).toBe(false);
    expect(hardenWebview(attach({ src: "file:///etc/passwd" }))).toBe(false);
    expect(hardenWebview(attach({ src: "javascript:alert(1)" }))).toBe(false);
    expect(hardenWebview(attach({ src: "about:blank" }))).toBe(true);
  });

  test("a chat browser shows web pages only", () => {
    expect(isBrowsable("https://example.com/a")).toBe(true);
    expect(isBrowsable("http://example.com")).toBe(true);
    expect(isBrowsable("about:blank")).toBe(true);
    expect(isBrowsable("chrome://settings")).toBe(false);
    expect(isBrowsable("file:///Users")).toBe(false);
  });

  test("a chat browser grants what Chrome grants without asking, and nothing else", () => {
    for (const granted of ["clipboard-sanitized-write", "sensors", "background-sync"])
      expect(allowsBrowserPermission(granted)).toBe(true);

    for (const denied of ["media", "geolocation", "notifications", "clipboard-read", "midi"])
      expect(allowsBrowserPermission(denied)).toBe(false);
  });

  test("the user agent is Chrome's, without the app and Electron", () => {
    expect(
      browserUserAgent(
        "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Comp AI/0.1.0 Chrome/140.0.0.0 Electron/45.5.0 Safari/537.36",
      ),
    ).toBe(
      "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    );
    expect(
      browserUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) CompAI/0.1.0 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36",
      ),
    ).toBe(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.109 Safari/537.36",
    );
  });
});
