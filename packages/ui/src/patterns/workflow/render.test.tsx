import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RunMark } from "./run-mark";
import { StepDetail } from "./step-detail";
import type { RunView, WorkflowStepView } from "./types";

const step = (key: string, extra: Partial<WorkflowStepView> = {}): WorkflowStepView => ({
  key,
  name: `Step ${key}`,
  label: "Reads the company",
  kind: "read",
  each: null,
  inputs: [{ name: "company_id", description: "The company" }],
  outputs: [],
  grants: [{ name: "get_company", access: "read" }],
  agent: null,
  hasCode: true,
  ...extra,
});

const run: RunView = {
  id: "wfr_1",
  state: "failed",
  preview: false,
  queuedAt: null,
  startedAt: "2026-11-28T09:00:00.000Z",
  finishedAt: "2026-11-28T09:00:05.000Z",
  steps: {
    a: {
      state: "succeeded",
      startedAt: "2026-11-28T09:00:00.000Z",
      finishedAt: "2026-11-28T09:00:00.900Z",
    },
    b: {
      state: "failed",
      startedAt: "2026-11-28T09:00:01.000Z",
      finishedAt: "2026-11-28T09:00:05.000Z",
      error: "[outcome_unknown] raw",
    },
  },
};

describe("RunMark", () => {
  it("says what a waiting step waits for instead of its timer", () => {
    const markup = renderToStaticMarkup(
      <RunMark
        state="waiting"
        run={{
          state: "waiting",
          startedAt: null,
          finishedAt: null,
          resumesAt: "2099-01-01T00:00:00.000Z",
          waitingFor: {
            word: "Needs sign-in",
            line: "Sign in to google.com again",
            action: "Sign in",
          },
        }}
      />,
    );

    expect(markup).toContain("Needs sign-in");
    expect(markup).not.toContain("Resumes in");
  });
});

describe("StepDetail", () => {
  it("shows a built-in step as locked, with what it does and no Code tab", () => {
    const html = renderToStaticMarkup(
      <StepDetail
        onClose={() => {}}
        onTabChange={() => {}}
        renderCode={() => <p>code</p>}
        step={step("check", {
          name: "Keep evidence up to date",
          label: "Built in",
          kind: "builtin",
          inputs: [],
          outputs: [{ name: "summary", description: "What the check wrote" }],
          grants: [],
          hasCode: false,
          builtin: {
            description: "Keeps each evidence item current.",
            starts: "Starts on 12 events",
          },
        })}
        tab="code"
      />,
    );

    expect(html).toContain("Keeps each evidence item current.");
    expect(html).toContain("Starts on 12 events");
    expect(html).toContain('data-slot="workflow-step-locked"');
    expect(html).toContain("Nobody can edit, move or delete it.");
    expect(html).not.toContain(">Code<");
    expect(html).not.toContain("get_company");
  });

  it("shows an unknown outcome as the plain sentence in the error block", () => {
    const html = renderToStaticMarkup(
      <StepDetail
        onClose={() => {}}
        onTabChange={() => {}}
        run={run.steps["b"]}
        step={step("b")}
        tab="last-run"
      />,
    );

    expect(html).toContain("may or may not have made this change");
    expect(html).not.toContain("[outcome_unknown]");
  });
});
