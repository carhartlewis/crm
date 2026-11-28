import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Spec 8: the workflow UI shows state without colour. No source file of these
// patterns may name a colour token or a toned component.
const BANNED =
  /\b(?:text|bg|border|ring|outline|stroke|fill|from|to|via)-(?:destructive|success|warning|brand|chart-\d|status-[a-z]+|red|green|amber|yellow|blue|violet|emerald)\b|var\(--(?:destructive|success|brand|chart-\d|status-[a-z-]+)\)|StatusDot|variant="destructive"|variant="success"/;

const directory = import.meta.dir;

const sources = [
  ...readdirSync(directory)
    .filter((name) => /\.(?:tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => join(directory, name)),
  join(directory, "..", "status-banner.tsx"),
  join(directory, "..", "confirm-dialog.tsx"),
];

describe("workflow patterns", () => {
  it.each(sources)("%s names no colour token", (path) => {
    expect(readFileSync(path, "utf8")).not.toMatch(BANNED);
  });
});
