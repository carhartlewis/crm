import { expect, test } from "bun:test";
import { browserReadsOnly, browserDecision, browserStepsDecision } from "./permissions.ts";

test("research can navigate while side-effecting browser actions require the chat's approval policy", () => {
  expect(browserReadsOnly("open")).toBe(true);
  expect(browserReadsOnly("snapshot")).toBe(true);
  // A capture reads the page; attaching it as proof is a separate change call (ADR 0058).
  expect(browserReadsOnly("capture")).toBe(true);

  for (const action of ["click", "fill", "press", "eval", "upload", "dialog", "unknown"]) {
    expect(browserReadsOnly(action)).toBe(false);
  }
});

test("Auto and Bypass leave browser decisions to the agent; Manual and Plan enforce their modes", () => {
  for (const action of ["click", "fill", "press", "eval", "upload", "dialog", "tab"]) {
    expect(browserDecision("auto", action)).toBe("run");
    expect(browserDecision("bypass", action)).toBe("run");
    expect(browserDecision("manual", action)).toBe("ask");
    expect(browserDecision("plan", action)).toBe("refuse");
  }

  for (const mode of ["auto", "bypass", "manual", "plan"] as const) {
    expect(browserDecision(mode, "snapshot")).toBe("run");
    expect(browserDecision(mode, "tab", ["list"])).toBe("run");
  }
});

test("a call's steps are decided together: one change makes Manual ask and Plan refuse", () => {
  const reading = [{ action: "open", args: ["https://example.com"] }, { action: "snapshot" }];
  const signingIn = [...reading, { action: "fill", args: ["@e2", "ada@example.com"] }];

  for (const mode of ["auto", "bypass", "manual", "plan"] as const)
    expect(browserStepsDecision(mode, reading)).toBe("run");

  expect(browserStepsDecision("auto", signingIn)).toBe("run");
  expect(browserStepsDecision("manual", signingIn)).toBe("ask");
  expect(browserStepsDecision("plan", signingIn)).toBe("refuse");
});
