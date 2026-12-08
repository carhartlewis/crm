import { describe, expect, test } from "bun:test";
import {
  BROWSER_ACTION_FAILED,
  callLabel,
  captureRequest,
  changesPage,
  commandError,
  cutPage,
  doneWords,
  needsPage,
  pageText,
  readsPage,
  stepActivity,
  stepReport,
  isSignInPage,
  signedIn,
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

test("readsPage: snapshots, gets, reads, screenshots, captures and eval read the page", () => {
  for (const action of ["snapshot", "get", "read", "screenshot", "capture", "eval"])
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

describe("captureRequest", () => {
  test("captures the full page by default", () => {
    expect(captureRequest([])).toEqual({ ok: true, fullPage: true, evidenceId: null });
  });

  test("takes viewport and an evidence item", () => {
    expect(captureRequest(["viewport", "--evidence", "evd_abc123"])).toEqual({
      ok: true,
      fullPage: false,
      evidenceId: "evd_abc123",
    });
  });

  test("refuses other arguments and a bad evidence id", () => {
    expect(captureRequest(["--full"]).ok).toBe(false);
    expect(captureRequest(["--evidence"]).ok).toBe(false);
    expect(captureRequest(["--evidence", "evd 1"]).ok).toBe(false);
  });

  test("a capture right after a change waits for it, and doesn't add the page", () => {
    expect(needsPage([["click", "@e1"], ["capture"]])).toBe(false);
  });
});

describe("sign-in pages (the shared browser)", () => {
  test("identity providers and a site's own login path are sign-in pages", () => {
    expect(isSignInPage("https://accounts.google.com/v3/signin/challenge/pwd?TL=x")).toBe(true);
    expect(isSignInPage("https://login.microsoftonline.com/common/oauth2/authorize")).toBe(true);
    expect(isSignInPage("https://github.com/login?return_to=%2Fsettings")).toBe(true);
    expect(isSignInPage("https://app.acme.com/login")).toBe(true);
    expect(isSignInPage("https://admin.google.com/ac/users")).toBe(false);
    expect(isSignInPage("not a url")).toBe(false);
  });

  test("signed in once the tab leaves the sign-in page for one that asks none", () => {
    const start = "https://accounts.google.com/v3/signin/identifier";

    expect(signedIn(start, start)).toBe(false);
    expect(signedIn(start, "https://accounts.google.com/v3/signin/challenge/pwd")).toBe(false);
    expect(signedIn(start, "")).toBe(false);
    expect(signedIn(start, "https://admin.google.com/ac/users")).toBe(true);
  });
});

describe("stepActivity (what the pane shows)", () => {
  test("screenshots and captures are shots; a capture is evidence of the whole page by default", () => {
    expect(stepActivity(["screenshot"])).toEqual({
      kind: "shot",
      label: "Taking a screenshot",
      fullPage: false,
      evidence: false,
    });
    expect(stepActivity(["screenshot", "--full", "page.png"])).toMatchObject({
      label: "Taking a full-page screenshot",
      fullPage: true,
    });
    expect(stepActivity(["capture", "--evidence", "evd_abc"])).toEqual({
      kind: "shot",
      label: "Capturing the whole page as evidence",
      fullPage: true,
      evidence: true,
    });
    expect(stepActivity(["capture", "viewport"])).toEqual({
      kind: "shot",
      label: "Capturing evidence",
      fullPage: false,
      evidence: true,
    });
    expect(stepActivity(["capture", "--evidence", "evd_abc", "viewport"])).toMatchObject({
      fullPage: false,
    });
  });

  test("a capture with bad arguments shows nothing, since it shoots nothing", () => {
    expect(stepActivity(["capture", "--full"])).toBeNull();
  });

  test("navigation names where it goes", () => {
    expect(stepActivity(["open", "https://a.example/b"])).toEqual({
      kind: "navigate",
      label: "Opening a.example",
    });
    expect(stepActivity(["open", "admin.google.com/ac/users"])?.label).toBe(
      "Opening admin.google.com",
    );
    expect(stepActivity(["back"])).toEqual({ kind: "navigate", label: "Going back" });
    expect(stepActivity(["forward"])?.label).toBe("Going forward");
    expect(stepActivity(["reload"])).toEqual({ kind: "navigate", label: "Reloading the page" });
  });

  test("scrolls carry their direction; waits wait for the page", () => {
    expect(stepActivity(["scroll", "down", "400"])).toEqual({
      kind: "scroll",
      label: "Scrolling down",
      direction: "down",
    });
    expect(stepActivity(["scroll", "left"])?.direction).toBe("left");
    expect(stepActivity(["scroll"])?.direction).toBe("down");
    expect(stepActivity(["wait", "--text", "Saved"])).toEqual({
      kind: "wait",
      label: "Waiting for the page",
    });
  });

  test("tab changes are tab activities; a tab list is not", () => {
    expect(stepActivity(["tab", "new", "https://a.example"])).toEqual({
      kind: "tab",
      label: "Opening a new tab",
    });
    expect(stepActivity(["tab", "t2"])?.kind).toBe("tab");
    expect(stepActivity(["tab", "close"])?.kind).toBe("tab");
    expect(stepActivity(["tab", "close", "t2"])?.kind).toBe("tab");
    expect(stepActivity(["tab", "list"])).toBeNull();
    expect(stepActivity(["tab"])).toBeNull();
  });

  test("steps the cursor shows, and reads, show no activity", () => {
    for (const step of [
      ["click", "@e1"],
      ["fill", "@e2", "Ada"],
      ["snapshot", "-i"],
      ["get", "text", "@e1"],
      ["press", "Enter"],
    ])
      expect(stepActivity(step)).toBeNull();
  });
});

describe("doneWords", () => {
  test("a shot says it was taken or saved, or that it failed; other kinds keep their words", () => {
    expect(doneWords("shot")).toBe("Screenshot taken");
    expect(doneWords("shot", true)).toBe("Saved as evidence");
    expect(doneWords("shot", true, "failed")).toBe("Could not take the screenshot");
    expect(doneWords("navigate", false, "done")).toBeNull();
    expect(doneWords("tab", false, "failed")).toBeNull();
  });
});

describe("callLabel", () => {
  test("a call reads as its first step the pane shows", () => {
    expect(callLabel([["capture"]])).toBe("Capturing the whole page as evidence");
    expect(
      callLabel([
        ["snapshot", "-i"],
        ["open", "https://a.example"],
        ["capture", "viewport"],
      ]),
    ).toBe("Opening a.example");
  });

  test("a call with nothing to show uses the browser", () => {
    expect(callLabel([["click", "@e1"], ["snapshot"]])).toBe("Using the browser");
  });
});
