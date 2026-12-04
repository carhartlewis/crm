import { describe, expect, test } from "bun:test";
import {
  allowsPermission,
  isAllowedExternal,
  isRendererUrl,
  isSettingsUrl,
  RENDERER_CSP,
  RENDERER_URL,
  rendererFile,
  windowPreferences,
} from "./security.ts";

describe("the agent's security policy", () => {
  test("only https leaves a packaged agent; dev may open the local web app", () => {
    expect(isAllowedExternal("https://app.trycomp.ai/device-connect", true)).toBe(true);
    expect(isAllowedExternal("http://localhost:3000/device-connect", true)).toBe(false);
    expect(isAllowedExternal("http://localhost:3000/device-connect", false)).toBe(true);
    expect(isAllowedExternal("http://evil.example/", false)).toBe(false);
    expect(isAllowedExternal("file:///etc/passwd", false)).toBe(false);
    expect(isAllowedExternal("javascript:alert(1)", false)).toBe(false);
  });

  test("a fix opens only its own platform's settings", () => {
    expect(
      isSettingsUrl("x-apple.systempreferences:com.apple.preference.security?FileVault", "macos"),
    ).toBe(true);
    expect(isSettingsUrl("ms-settings:windowsdefender", "windows")).toBe(true);
    expect(isSettingsUrl("ms-settings:windowsdefender", "macos")).toBe(false);
    expect(isSettingsUrl("https://example.com", "macos")).toBe(false);
  });

  test("the window shows only the renderer's page", () => {
    expect(isRendererUrl(RENDERER_URL)).toBe(true);
    expect(isRendererUrl(`${RENDERER_URL}#status`)).toBe(true);
    expect(isRendererUrl("comp-agent://other/index.html")).toBe(false);
    expect(isRendererUrl("file:///tmp/index.html")).toBe(false);
    expect(isRendererUrl("https://example.com/")).toBe(false);
  });

  test("the renderer scheme serves only files of the bundle", () => {
    expect(rendererFile("comp-agent://app/index.html", "/app/dist/renderer")).toBe(
      "/app/dist/renderer/index.html",
    );
    expect(rendererFile("comp-agent://app/chunk-1.js", "/app/dist/renderer/")).toBe(
      "/app/dist/renderer/chunk-1.js",
    );
    expect(rendererFile("comp-agent://app/../../etc/passwd", "/r")).toBeNull();
    expect(rendererFile("comp-agent://app/%2e%2e%2fsecret", "/r")).toBeNull();
    expect(rendererFile("comp-agent://app/a/b.js", "/r")).toBeNull();
    expect(rendererFile("comp-agent://evil/index.html", "/r")).toBeNull();
    expect(rendererFile("file:///etc/passwd", "/r")).toBeNull();
  });

  test("every permission is denied", () => {
    for (const permission of ["media", "notifications", "geolocation", "clipboard-read"]) {
      expect(allowsPermission(permission)).toBe(false);
    }
  });

  test("the renderer is isolated and sandboxed, with no network", () => {
    expect(windowPreferences("/preload.cjs")).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    });
    expect(RENDERER_CSP).toContain("connect-src 'none'");
    expect(RENDERER_CSP).toContain("default-src 'none'");
  });
});
