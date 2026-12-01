import { expect, test } from "bun:test";
import { brands, createClientHints } from "./client-hints.ts";

const identity = {
  chromeVersion: "156.0.8078.109",
  platform: "macOS",
  platformVersion: "27.0.1",
  architecture: "arm",
};

test("brands match what Chromium 156 reports in navigator.userAgentData", () => {
  expect(brands("156.0.8078.109")).toEqual([
    { brand: "Not:A-Brand", version: "8" },
    { brand: "Chromium", version: "156" },
  ]);
  expect(brands("156.0.8078.109", true)).toEqual([
    { brand: "Not:A-Brand", version: "8.0.0.0" },
    { brand: "Chromium", version: "156.0.8078.109" },
  ]);
  // An odd major puts Chromium first, with another GREASE spelling.
  expect(brands("157.0.1.2").map((each) => each.brand)).toEqual(["Chromium", "Not-A.Brand"]);
});

test("every secure request carries the low-entropy hints; plain HTTP carries none", () => {
  const hints = createClientHints(identity);

  expect(hints.headers("https://a.example/x", { Accept: "*/*" })).toEqual({
    Accept: "*/*",
    "sec-ch-ua": '"Not:A-Brand";v="8", "Chromium";v="156"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"macOS"',
  });
  expect(hints.headers("http://a.example/x", { Accept: "*/*" })).toEqual({ Accept: "*/*" });
});

test("a site gets the hints it asked for on a page load, and only that site", () => {
  const hints = createClientHints(identity);

  hints.received("https://a.example/", "mainFrame", {
    "Accept-CH": "Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List, Viewport-Width",
  });
  // A subresource can't ask.
  hints.received("https://b.example/x.js", "script", { "accept-ch": "Sec-CH-UA-Arch" });

  expect(hints.headers("https://a.example/api", {})).toMatchObject({
    "sec-ch-ua-platform-version": '"27.0.1"',
    "sec-ch-ua-full-version-list": '"Not:A-Brand";v="8.0.0.0", "Chromium";v="156.0.8078.109"',
  });
  expect(hints.headers("wss://a.example/socket", {})).toHaveProperty("sec-ch-ua-platform-version");
  expect(hints.headers("https://b.example/", {})).not.toHaveProperty("sec-ch-ua-arch");
  expect(hints.headers("https://a.example/", {})).not.toHaveProperty("viewport-width");
});
