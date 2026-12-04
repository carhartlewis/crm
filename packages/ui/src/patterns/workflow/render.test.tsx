import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "../../components/theme-provider";
import { StatusBanner } from "../status-banner";
import { PreviewCard } from "./preview-card";
import { RunMark } from "./run-mark";
import { StepDetail } from "./step-detail";
import type { RunView, WorkflowStepView, WorkflowView } from "./types";
import { WorkflowCanvas } from "./workflow-canvas";
import { WorkflowLogs } from "./workflow-logs";

// Server renders of the patterns: what each one draws for a given state, with
// no browser. The canvas needs xyflow's measurements to place nodes, so this
// checks only that it renders its frame and names.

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

const view: WorkflowView = {
  nodes: [step("a"), step("b", { kind: "agent", hasCode: false })],
  edges: [
    { from: "trigger", to: "a" },
    { from: "a", to: "b" },
  ],
  triggers: [{ kind: "event", sentence: "When a company is created" }],
};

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
  it("draws the word with its detail, and a spacer for Not run on a card", () => {
    expect(
      renderToStaticMarkup(
        <RunMark
          state="queued"
          run={{ state: "queued", queuePosition: 2, startedAt: null, finishedAt: null }}
        />,
      ),
    ).toContain("Queued · #2");
    expect(renderToStaticMarkup(<RunMark state="not_run" />)).toContain("Not run");
    expect(renderToStaticMarkup(<RunMark spacer state="not_run" />)).not.toContain("Not run");
  });
});

describe("StepDetail", () => {
  it("shows the details tab with ports and grants as copyable text", () => {
    const html = renderToStaticMarkup(
      <StepDetail onClose={() => {}} onTabChange={() => {}} step={step("a")} tab="details" />,
    );

    expect(html).toContain("company_id");
    expect(html).toContain("get_company");
    expect(html).toContain("select-text");
    expect(html).toContain('data-slot="workflow-step-detail"');
  });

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

describe("WorkflowLogs", () => {
  it("says when there are no logs", () => {
    const html = renderToStaticMarkup(
      <WorkflowLogs
        collapsed={false}
        entries={[]}
        onToggle={() => {}}
        onViewChange={() => {}}
        view="list"
      />,
    );

    expect(html).toContain("No logs yet");
  });

  it("draws the waterfall with a bar per step that ran", () => {
    const html = renderToStaticMarkup(
      <WorkflowLogs
        collapsed={false}
        entries={[
          { id: "1", at: run.startedAt ?? "", step: "Step a", state: "succeeded", message: "Done" },
        ]}
        onToggle={() => {}}
        onViewChange={() => {}}
        runState="failed"
        steps={view.nodes}
        timeline={{
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          running: false,
          rows: [
            {
              id: "trigger",
              kind: "trigger",
              name: "Starts when",
              state: "succeeded",
              startedAt: run.startedAt,
              finishedAt: run.startedAt,
            },
            {
              id: "a",
              kind: "step",
              name: "Step a",
              state: "succeeded",
              startedAt: run.steps["a"]?.startedAt ?? null,
              finishedAt: run.steps["a"]?.finishedAt ?? null,
            },
          ],
        }}
        view="timeline"
      />,
    );

    expect(html).toContain('data-slot="workflow-timeline-bar"');
    expect(html).toContain("Started");
    expect(html).toContain("Total 5.0s");
  });
});

describe("PreviewCard and StatusBanner", () => {
  it("lists would-do lines in muted text", () => {
    const html = renderToStaticMarkup(
      <PreviewCard
        state="succeeded"
        title="The preview ran"
        wouldDo={["Update Acme's industry"]}
      />,
    );

    expect(html).toContain("Update Acme&#x27;s industry");
    expect(html).toContain("text-muted-foreground");
  });

  it("draws a neutral banner", () => {
    const html = renderToStaticMarkup(
      <StatusBanner label="Preset update" lead="A newer version is ready." />,
    );

    expect(html).toContain('aria-label="Preset update"');
  });
});

describe("WorkflowCanvas", () => {
  it("draws the empty state when there are no steps", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <WorkflowCanvas
          onSelect={() => {}}
          selectedId={null}
          view={{ ...view, nodes: [], edges: [] }}
        />
      </ThemeProvider>,
    );

    expect(html).toContain("No steps yet");
  });

  it("renders the frame for a graph", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <WorkflowCanvas onSelect={() => {}} run={run} selectedId="a" view={view} />
      </ThemeProvider>,
    );

    expect(html).toContain('data-slot="workflow-canvas"');
    expect(html).toContain('aria-label="Workflow"');
  });

  it("links its own stylesheets, xyflow's first, so they stay out of the first-view CSS", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <WorkflowCanvas onSelect={() => {}} selectedId={null} view={view} />
      </ThemeProvider>,
    );

    const links = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map((match) => match[0]);

    expect(links).toHaveLength(2);
    expect(links[0]).toContain("base");
    expect(links[1]).toContain("workflow-canvas");
    expect(links.every((link) => link.includes('data-precedence="workflow-canvas"'))).toBe(true);
  });
});
