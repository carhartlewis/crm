import { describe, expect, test } from "bun:test";
import { promptFor, publishApproval, publishSummary, statusApproval } from "./approvals.ts";
import { fakeApi, TOOLS, workflowView } from "./testing/fake-api.ts";
import type { WorkflowView } from "./workflow-api.ts";

const node = (overrides: Partial<WorkflowView["definition"]["nodes"][number]>) => ({
  key: "load",
  name: "Load the company",
  label: "",
  kind: "read" as const,
  inputs: [],
  outputs: [],
  tools: [],
  agent: null,
  each: null,
  hasCode: true,
  ...overrides,
});

const view = workflowView({
  name: "Research new\ncompanies",
  definition: {
    nodes: [
      node({
        tools: [
          { kind: "comp", tool: "get_company" },
          { kind: "comp", tool: "update_company" },
          { kind: "comp", tool: "mystery" },
        ],
      }),
      node({
        key: "research",
        name: "Research it",
        kind: "agent",
        hasCode: false,
        agent: {
          skill: "research-company",
          task: "Research {{inputs.company_id}}",
          returns: [],
          permissionMode: "auto",
        },
        each: { from: "ids", batch: 10, maxItems: 500, failWhen: "all" },
      }),
      node({
        key: "tell",
        name: "Tell the team",
        tools: [{ kind: "app", connectionId: "con_slack", access: "write" }],
      }),
    ],
    edges: [],
    triggers: [
      { type: "event", event: "company.created", enabled: true },
      {
        type: "schedule",
        schedule: { cron: "0 9 * * 1", timezone: "Europe/London" },
        enabled: false,
      },
    ],
    manual: {
      input: [{ name: "company_id", type: "string", description: "", required: true }],
      subject: null,
      dedupe: false,
    },
  },
});

describe("the publish summary", () => {
  const text = publishSummary(view, TOOLS, "Adds a Slack message.");

  test("names the workflow on one line and the note", () => {
    expect(text.split("\n")[0]).toBe("Publish “Research new companies”?");
    expect(text).toContain("What changed: Adds a Slack message.");
  });

  test("lists how it starts", () => {
    expect(text).toContain(
      "Starts: When a company is created; On the cron 0 9 * * 1, Europe/London (off); By hand, with company_id",
    );
  });

  test("lists each step's grants with the writes marked", () => {
    expect(text).toContain("Tools (2 writes):");
    expect(text).toContain(
      "- Load the company: get_company (reads), update_company (WRITES), mystery (read or write unknown)",
    );
    expect(text).toContain("- Tell the team: Slack (WRITES)");
  });

  test("lists the agent steps", () => {
    expect(text).toContain(
      "- Research it: skill research-company, Auto permissions, for each batch of 10 (at most 500 items)",
    );
  });

  test("says when nothing starts it and when problems block it", () => {
    const empty = publishSummary(
      workflowView({ problems: [{ path: "triggers", message: "Add a trigger." }] }),
      null,
      "",
    );

    expect(empty).toContain("Starts: nothing");
    expect(empty).toContain("Tools: none");
    expect(empty).toContain("Agent steps: none");
    expect(empty).toContain("Problems: 1");
  });
});

describe("approval policies", () => {
  test("publish asks the member with the summary", async () => {
    const { api } = fakeApi({ getWorkflow: async () => ({ ok: true, value: view }) });

    expect(await publishApproval({ callId: "call_1", api }, "Adds a Slack message.")).toBe(
      "user-approval",
    );
    expect(promptFor("call_1", "fallback")).toBe(
      publishSummary(view, TOOLS, "Adds a Slack message."),
    );
  });

  test("publish on a system workflow by a member is refused before a dialog", async () => {
    const system = workflowView({ system: true, presetKey: "research-company", canEdit: false });
    const { api } = fakeApi({ getWorkflow: async () => ({ ok: true, value: system }) });

    const status = await publishApproval({ callId: "call_2", api }, "x");

    expect(status).toMatchObject({
      type: "denied",
      reason: expect.stringContaining("owner or admin"),
    });
    expect(promptFor("call_2", "fallback")).toBe("fallback");
  });

  test("publish still asks when the tool list cannot be read", async () => {
    const { api } = fakeApi({
      getWorkflow: async () => ({ ok: true, value: view }),
      listTools: async () => ({ ok: false, code: "forbidden", message: "No." }),
    });

    expect(await publishApproval({ callId: "call_3", api }, "")).toBe("user-approval");
    expect(promptFor("call_3", "")).toContain("update_company (read or write unknown)");
  });

  test("pause and resume ask first, and refuse a member who may not edit", async () => {
    const { api } = fakeApi({ getWorkflow: async () => ({ ok: true, value: view }) });

    expect(await statusApproval({ callId: "call_4", api }, "pause")).toBe("user-approval");
    expect(promptFor("call_4", "")).toStartWith("Pause “Research new companies”?");

    expect(await statusApproval({ callId: "call_5", api }, "resume")).toBe("user-approval");
    expect(promptFor("call_5", "")).toContain("When a company is created");

    const locked = fakeApi({
      getWorkflow: async () => ({ ok: true, value: workflowView({ canEdit: false }) }),
    });

    expect(await statusApproval({ callId: "call_6", api: locked.api }, "pause")).toMatchObject({
      type: "denied",
    });
  });
});
