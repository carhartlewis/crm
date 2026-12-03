import { describe, expect, it } from "bun:test";
import { WORKFLOW_COPY } from "./copy";
import { firstErrorLine, stepErrorCode, stepErrorText } from "./step-error";

describe("stepErrorCode", () => {
  it("reads the marker a run wrote, and nothing from a plain error", () => {
    expect(stepErrorCode("[outcome_unknown] Comp AI may or may not")).toBe("outcome_unknown");
    expect(stepErrorCode("page.items is undefined")).toBeUndefined();
    expect(stepErrorCode("[Threw] boom")).toBeUndefined();
  });
});

describe("stepErrorText", () => {
  it("shows the plain sentence for an unknown outcome, the raw text otherwise", () => {
    expect(stepErrorText("[outcome_unknown] raw text")).toBe(WORKFLOW_COPY.outcomeUnknown);
    expect(stepErrorText("page.items is undefined")).toBe("page.items is undefined");
    expect(stepErrorText("[outcome_unknown] raw", "Check it")).toBe("Check it");
  });
});

describe("firstErrorLine", () => {
  it("keeps the first line only", () => {
    expect(firstErrorLine("TypeError: x\n    at step.ts:3")).toBe("TypeError: x");
  });
});
