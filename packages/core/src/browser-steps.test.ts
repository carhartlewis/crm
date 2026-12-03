import { describe, expect, test } from "bun:test";
import {
  BROWSER_ACTION_FAILED,
  changesPage,
  commandError,
  cutPage,
  needsPage,
  pageText,
  readsPage,
  stepReport,
} from "./browser-steps.ts";

describe("changesPage", () => {
  test("navigation and clicks change the page; reads, fills and tab lists don't", () => {
    expect(changesPage(["click", "@e1"])).toBe(true);
    expect(changesPage(["open", "https://example.com"])).toBe(true);
    expect(changesPage(["tab", "t2"])).toBe(true);
    expect(changesPage(["tab", "list"])).toBe(false);
    expect(changesPage(["fill", "@e2", "Ada"])).toBe(false);
    expect(changesPage(["snapshot", "-c"])).toBe(false);
  });

  test("find changes the page only when it acts", () => {
    expect(changesPage(["find", "text", "Sign in", "click"])).toBe(true);
    expect(changesPage(["find", "role", "heading", "text"])).toBe(false);
  });
});

test("readsPage: snapshots, gets, reads, screenshots and eval read the page", () => {
  for (const action of ["snapshot", "get", "read", "screenshot", "eval"])
    expect(readsPage([action])).toBe(true);

  for (const action of ["click", "wait", "fill", "tab"]) expect(readsPage([action])).toBe(false);
  expect(readsPage([])).toBe(false);
});

describe("needsPage", () => {
  test("a call that changed the page ends with it", () => {
    expect(
      needsPage([
        ["fill", "@e2", "Ada"],
        ["click", "@e3"],
      ]),
    ).toBe(true);
    expect(
      needsPage([
        ["click", "@e3"],
        ["wait", "--text", "Saved"],
      ]),
    ).toBe(true);
  });

  test("not when the last step reads, or nothing changed", () => {
    expect(
      needsPage([
        ["click", "@e3"],
        ["get", "text", "@e9"],
      ]),
    ).toBe(false);
    expect(
      needsPage([
        ["open", "https://example.com"],
        ["snapshot", "-i"],
      ]),
    ).toBe(false);
    expect(needsPage([["fill", "@e2", "Ada"]])).toBe(false);
    expect(needsPage([])).toBe(false);
  });
});

describe("commandError", () => {
  test("keeps agent-browser's reason and drops its launch notes", () => {
    expect(
      commandError(
        "[agent-browser] launched browser\n--- AGENT_BROWSER_PAGE_CONTENT nonce=1 origin=unknown ---\n✗ Unknown ref: e9\n--- END_AGENT_BROWSER_PAGE_CONTENT nonce=1 ---\n",
        "",
      ),
    ).toBe(
      "--- AGENT_BROWSER_PAGE_CONTENT nonce=1 origin=unknown ---\n✗ Unknown ref: e9\n--- END_AGENT_BROWSER_PAGE_CONTENT nonce=1 ---",
    );
  });

  test("falls back to the output, then to a plain failure", () => {
    expect(commandError("", "unknown flag '--bogus'")).toBe("unknown flag '--bogus'");
    expect(commandError("[agent-browser] launched browser\n", "  ")).toBe(BROWSER_ACTION_FAILED);
  });
});

const page = (body: string) =>
  `--- AGENT_BROWSER_PAGE_CONTENT nonce=1 origin=https://example.com ---\n${body}\n--- END_AGENT_BROWSER_PAGE_CONTENT nonce=1 ---\n`;

describe("cutPage", () => {
  test("a short page stays whole", () => {
    expect(cutPage(page('- button "Go" [ref=e1]'))).toBe(page('- button "Go" [ref=e1]').trim());
  });

  test("a long page is cut on a line and keeps its closing boundary", () => {
    const cut = cutPage(
      page(Array.from({ length: 50 }, (_, index) => `- line ${index}`).join("\n")),
      200,
    );

    expect(cut.length).toBeLessThan(400);
    expect(cut).toContain("… (cut at 200 characters");
    expect(cut.endsWith("--- END_AGENT_BROWSER_PAGE_CONTENT nonce=1 ---")).toBe(true);
    expect(cut).not.toContain("- line 49");
  });
});

describe("pageText", () => {
  test("a settled page reads as it is; a busy one warns before acting again", () => {
    const snapshot = page('- button "Go" [ref=e1]');

    expect(pageText(snapshot, true)).toBe(snapshot.trim());
    expect(pageText(snapshot, false)).toBe(
      `(Still loading after 1.5 s, so it may change: wait for the result you expect before acting again.)\n${snapshot.trim()}`,
    );
  });
});

describe("stepReport", () => {
  test("one step answers with its output, and the page after it", () => {
    expect(stepReport([{ action: "click", output: "✓ Done", failed: false }], 1, null)).toBe(
      "✓ Done",
    );
    expect(stepReport([{ action: "click", output: "✓ Done", failed: false }], 1, "PAGE")).toBe(
      "✓ Done\n\nThe page now:\nPAGE",
    );
  });

  test("several steps are numbered, and a failure says what didn't run", () => {
    const report = stepReport(
      [
        { action: "fill", output: "✓ Done", failed: false },
        { action: "click", output: "✗ Unknown ref: e9", failed: true },
      ],
      4,
      "PAGE",
    );

    expect(report).toBe(
      [
        "1. fill: ✓ Done",
        "2. click failed: ✗ Unknown ref: e9",
        "Steps 3–4 did not run.",
        "Refs change when the page changes: use the refs on the page below.",
        "",
        "The page now:",
        "PAGE",
      ].join("\n"),
    );
  });

  test("the last step failing leaves nothing unrun", () => {
    expect(
      stepReport(
        [
          { action: "fill", output: "", failed: false },
          { action: "wait", output: "✗ Wait timed out", failed: true },
        ],
        2,
        null,
      ),
    ).toBe("1. fill: Done\n2. wait failed: ✗ Wait timed out");
  });
});
