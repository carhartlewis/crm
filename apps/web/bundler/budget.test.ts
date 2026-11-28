import { describe, expect, test } from "bun:test";
import {
  BUDGETS,
  checkBudgets,
  coldEntryFiles,
  routeSourceOf,
  routeStartupFiles,
} from "./budget.ts";

const files = new Map(
  Object.entries({
    "main.js":
      'import{a as b}from"./chunk-a.js";import"./chunk-b.js";const lazy=()=>import("./route-lazy.js");',
    "chunk-a.js": 'import{x}from"./chunk-b.js";export const a=1;',
    "chunk-b.js": "export const x=2;",
    "route-lazy.js": "export default 3;",
    "main.css": "body{color:red}",
  }),
);

const read = (file: string) => files.get(file) ?? "";

const html =
  '<link rel="stylesheet" href="./main.css"><script type="module" src="./main.js"></script>';

describe("cold-entry budget", () => {
  test("follows static imports once and excludes dynamic imports", () => {
    expect(coldEntryFiles(html, read)).toEqual({
      js: ["main.js", "chunk-a.js", "chunk-b.js"],
      css: ["main.css"],
    });
  });

  test("fails when a budget is exceeded", () => {
    const report = checkBudgets(html, read, { ...BUDGETS, coldEntryJs: 1 });

    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toStartWith("cold-entry JS");
  });

  test("passes within budget", () => {
    expect(checkBudgets(html, read).failures).toEqual([]);
  });
});

/**
 * A cold entry that lazy-loads two routes and one ⌘K-style tool. Route A statically imports a
 * chunk of its own, one chunk route B shares and one chunk cold entry already has, and lazy-loads
 * a large editor.
 */
const app = new Map(
  Object.entries({
    "main.js":
      'import{x}from"./shared.js";const a=()=>import("./route-a.js"),b=()=>import("./route-b.js"),k=()=>import("./palette.js");',
    "shared.js": "export const x=1;",
    "route-a.js":
      'import{x}from"./shared.js";import{y}from"./route-a-dep.js";import{z}from"./kit.js";const e=()=>import("./editor.js");export default 1;',
    "route-a-dep.js": "export const y=2;",
    "route-b.js": 'import{z}from"./kit.js";export default 2;',
    "kit.js": "export const z=3;",
    "editor.js": `export const editor="${"e".repeat(200_000)}";`,
    "palette.js": "export default 4;",
    "route-a.js.map": JSON.stringify({ sources: ["../src/routes/_authed/workflows/$id.lazy.tsx"] }),
    "route-b.js.map": JSON.stringify({ sources: ["../src/routes/_authed/deals.lazy.tsx"] }),
    "palette.js.map": JSON.stringify({ sources: ["../src/components/command-palette.tsx"] }),
  }),
);

const readApp = (file: string) => {
  const text = app.get(file);

  if (text === undefined) throw new Error(`no ${file}`);

  return text;
};

const appHtml = '<script type="module" src="./main.js"></script>';

const noCeilings = { ...BUDGETS, routeCeilings: {} };

describe("route startup budget", () => {
  test("a route chunk's source map names its file under src/routes", () => {
    expect(routeSourceOf("route-a.js", readApp)).toBe("_authed/workflows/$id.lazy.tsx");
    expect(routeSourceOf("palette.js", readApp)).toBeNull();
    // No map: not a route.
    expect(routeSourceOf("route-a-dep.js", readApp)).toBeNull();
  });

  test("counts what only the route loads: not cold entry, shared chunks or its lazy editor", () => {
    expect(routeStartupFiles(appHtml, readApp)).toEqual([
      {
        chunk: "route-a.js",
        route: "_authed/workflows/$id.lazy.tsx",
        files: ["route-a.js", "route-a-dep.js", "kit.js"],
        own: ["route-a.js", "route-a-dep.js"],
      },
      {
        chunk: "route-b.js",
        route: "_authed/deals.lazy.tsx",
        files: ["route-b.js", "kit.js"],
        own: ["route-b.js"],
      },
    ]);
  });

  test("a lazily loaded editor never fails the route's budget", () => {
    const report = checkBudgets(appHtml, readApp, noCeilings);

    expect(report.routes.map((route) => route.route)).toEqual([
      "_authed/workflows/$id.lazy.tsx",
      "_authed/deals.lazy.tsx",
    ]);
    expect(report.routes[0]?.brotli).toBeLessThan(BUDGETS.routeStartupJs);
    expect(report.routes[0]?.total).toBeGreaterThan(report.routes[0]?.brotli ?? 0);
    expect(report.failures).toEqual([]);
  });

  test("fails a route whose route-specific JS is over its budget", () => {
    const report = checkBudgets(appHtml, readApp, { ...noCeilings, routeStartupJs: 1 });

    expect(report.failures).toHaveLength(2);
    expect(report.failures[0]).toStartWith("route startup JS _authed/workflows/$id.lazy.tsx");
  });

  test("a route with a ceiling fails only above the ceiling", () => {
    const tight = { ...noCeilings, routeStartupJs: 1 };

    const deals = (ceiling: number) =>
      checkBudgets(appHtml, readApp, {
        ...tight,
        routeCeilings: { "_authed/deals.lazy.tsx": ceiling, "_authed/workflows/$id.lazy.tsx": 1e6 },
      }).failures;

    expect(deals(1e6)).toEqual([]);
    expect(deals(1)).toHaveLength(1);
    expect(deals(1)[0]).toStartWith("route startup JS _authed/deals.lazy.tsx");
  });
});
