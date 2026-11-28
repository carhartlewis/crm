import { describe, expect, test } from "bun:test";
import {
  editWorkflow,
  editWorkflowInput,
  getRun,
  getWorkflow,
  listTools,
  previewRun,
  publish,
  readStep,
  rename,
  setEventTrigger,
  setManualInput,
  setManualInputInput,
  setSchedule,
  setScheduleInput,
  tryTool,
  tryToolInput,
} from "./editor-tools.ts";
import { fakeApi, workflowView } from "./testing/fake-api.ts";
import type { Refusal } from "./workflow-api.ts";

const forbidden: Refusal = {
  ok: false,
  code: "forbidden",
  message: "Only an owner or admin can change a system workflow.",
};

const systemView = workflowView({ system: true, presetKey: "research-company", canEdit: false });

describe("reading", () => {
  test("get_workflow passes the draft through", async () => {
    const { api } = fakeApi({ getWorkflow: async () => ({ ok: true, value: systemView }) });

    expect(await getWorkflow(api)).toEqual({ ok: true, workflow: systemView });
  });

  test("read_step asks for the key and returns the code", async () => {
    const { api, calls } = fakeApi();

    const result = await readStep(api, { key: "load" });

    expect(calls).toEqual([{ method: "readStep", arg: "load" }]);
    expect(result).toMatchObject({ ok: true, key: "load", code: expect.any(String) });
  });

  test("an unknown step is a refusal with a next step", async () => {
    const { api } = fakeApi({
      readStep: async () => ({ ok: false, code: "not_found", message: "No step load." }),
    });

    expect(await readStep(api, { key: "load" })).toMatchObject({
      ok: false,
      code: "not_found",
      next: expect.stringContaining("get_workflow"),
    });
  });
});

describe("edit_workflow", () => {
  test("sends the ops with defaults filled in", async () => {
    const { api, calls } = fakeApi();

    const input = editWorkflowInput.parse({
      ops: [
        {
          op: "add_step",
          after: ["trigger"],
          node: { key: "load", name: "Load the company", kind: "read", code: "x" },
        },
        { op: "replace_in_step_code", key: "load", find: "x", replace: "y" },
        { op: "set_edges", edges: [{ from: "trigger", to: "load" }] },
      ],
    });

    expect(await editWorkflow(api, input)).toMatchObject({ ok: true, problems: [] });

    expect(calls[0]?.arg).toEqual([
      {
        op: "add_step",
        after: ["trigger"],
        node: {
          key: "load",
          name: "Load the company",
          label: "",
          kind: "read",
          inputs: [],
          outputs: [],
          tools: [],
          code: "x",
          agent: null,
          each: null,
        },
      },
      { op: "replace_in_step_code", key: "load", find: "x", replace: "y" },
      { op: "set_edges", edges: [{ from: "trigger", to: "load" }] },
    ]);
  });

  test("a patch carries only the fields that change, and never code", () => {
    const input = editWorkflowInput.parse({
      ops: [{ op: "update_step", key: "load", patch: { name: "Read it", code: "nope" } }],
    });

    expect(input.ops[0]).toEqual({ op: "update_step", key: "load", patch: { name: "Read it" } });
  });

  test("a system workflow answers forbidden with what to tell the member", async () => {
    const { api } = fakeApi({ editDraft: async () => forbidden });

    const result = await editWorkflow(api, {
      ops: [{ op: "remove_step", key: "load" }],
    });

    expect(result).toMatchObject({ ok: false, code: "forbidden", message: forbidden.message });
    expect("next" in result && result.next).toContain("owner or admin");
  });

  test("an invalid edit returns the problems", async () => {
    const problems = [{ path: "nodes[0].key", message: "Each step needs its own key." }];

    const { api } = fakeApi({
      editDraft: async () => ({ ok: false, code: "invalid", message: "Refused.", problems }),
    });

    expect(await editWorkflow(api, { ops: [{ op: "remove_step", key: "a" }] })).toMatchObject({
      ok: false,
      code: "invalid",
      problems,
    });
  });

  test("saved problems come back with a note", async () => {
    const problems = [{ path: "triggers", message: "Add a trigger." }];
    const { api } = fakeApi({ editDraft: async () => ({ ok: true, value: { problems } }) });

    expect(await editWorkflow(api, { ops: [{ op: "remove_step", key: "a" }] })).toMatchObject({
      ok: true,
      problems,
      next: expect.stringContaining("block publishing"),
    });
  });
});

describe("rename and triggers", () => {
  const triggered = workflowView({
    definition: {
      nodes: [],
      edges: [],
      manual: null,
      triggers: [
        { type: "event", event: "deal.created", enabled: false },
        { type: "schedule", schedule: { every: "day", timezone: "UTC" }, enabled: true },
      ],
    },
  });

  test("rename sends one rename op", async () => {
    const { api, calls } = fakeApi();

    await rename(api, { name: "Research new contacts" });

    expect(calls[0]?.arg).toEqual([{ op: "rename", name: "Research new contacts" }]);
  });

  test("set_schedule replaces the schedule and keeps the events", async () => {
    const { api, calls } = fakeApi({ getWorkflow: async () => ({ ok: true, value: triggered }) });

    await setSchedule(
      api,
      setScheduleInput.parse({ schedule: { cron: "0 9 * * 1", timezone: "Europe/London" } }),
    );

    const ops = calls.find((call) => call.method === "editDraft")?.arg;

    expect(ops).toEqual([
      {
        op: "set_triggers",
        triggers: [
          { type: "event", event: "deal.created", enabled: false },
          {
            type: "schedule",
            schedule: { cron: "0 9 * * 1", timezone: "Europe/London" },
            enabled: true,
          },
        ],
      },
    ]);
  });

  test("set_schedule with null removes it", async () => {
    const { api, calls } = fakeApi({ getWorkflow: async () => ({ ok: true, value: triggered }) });

    await setSchedule(api, { schedule: null, enabled: true });

    expect(calls.find((call) => call.method === "editDraft")?.arg).toEqual([
      { op: "set_triggers", triggers: [{ type: "event", event: "deal.created", enabled: false }] },
    ]);
  });

  test("set_event_trigger replaces the events, keeps the schedule and an event's off switch", async () => {
    const { api, calls } = fakeApi({ getWorkflow: async () => ({ ok: true, value: triggered }) });

    await setEventTrigger(api, { events: ["deal.created", "deal.stage_changed", "deal.created"] });

    expect(calls.find((call) => call.method === "editDraft")?.arg).toEqual([
      {
        op: "set_triggers",
        triggers: [
          { type: "schedule", schedule: { every: "day", timezone: "UTC" }, enabled: true },
          { type: "event", event: "deal.created", enabled: false },
          { type: "event", event: "deal.stage_changed", enabled: true },
        ],
      },
    ]);
  });

  test("a trigger change on a system workflow is refused before it saves", async () => {
    const { api, calls } = fakeApi({
      getWorkflow: async () => ({ ok: true, value: systemView }),
      editDraft: async () => forbidden,
    });

    const result = await setEventTrigger(api, { events: ["company.created"] });

    expect(result).toMatchObject({ ok: false, code: "forbidden" });
    expect(calls.map((call) => call.method)).toEqual(["getWorkflow", "editDraft"]);
  });

  test("set_manual_input fills the defaults", async () => {
    const { api, calls } = fakeApi();

    await setManualInput(
      api,
      setManualInputInput.parse({
        manual: { input: [{ name: "field_id", type: "string", description: "The field" }] },
      }),
    );

    expect(calls[0]?.arg).toEqual([
      {
        op: "set_manual",
        manual: {
          input: [{ name: "field_id", type: "string", description: "The field", required: true }],
          subject: null,
          dedupe: false,
        },
      },
    ]);
  });
});

describe("tools", () => {
  test("list_tools gives a short list without schemas", async () => {
    const { api } = fakeApi();

    const result = await listTools(api, {});

    expect(result).toMatchObject({ ok: true });
    expect("tools" in result && result.tools.map((tool) => [tool.name, tool.access])).toEqual([
      ["get_company", "read"],
      ["update_company", "write"],
      ["send_message", "write"],
    ]);
    expect(JSON.stringify(result)).not.toContain("inputSchema");
  });

  test("list_tools with names gives schemas and the names it did not find", async () => {
    const { api } = fakeApi();

    const result = await listTools(api, { names: ["get_company", "nope"] });

    expect(result).toMatchObject({
      ok: true,
      tools: [{ name: "get_company", inputSchema: { required: ["id"] } }],
      missing: ["nope"],
    });
  });

  test("try_tool returns a read's answer", async () => {
    const { api, calls } = fakeApi();

    const result = await tryTool(
      api,
      tryToolInput.parse({ tool: "get_company", input: { id: "1" } }),
    );

    expect(result).toEqual({ ok: true, output: { id: "com_1" } });
    expect(calls[0]?.arg).toEqual({ tool: "get_company", input: { id: "1" } });
  });

  test("try_tool on a write answers approval_required and says what to do", async () => {
    const { api } = fakeApi({
      tryTool: async () => ({
        ok: true,
        value: { ok: false, code: "approval_required", message: "update_company writes." },
      }),
    });

    const result = await tryTool(
      api,
      tryToolInput.parse({ tool: "update_company", input: { id: "1" } }),
    );

    expect(result).toMatchObject({
      ok: false,
      code: "approval_required",
      next: expect.stringContaining("preview_run"),
    });
  });
});

describe("runs and publishing", () => {
  test("preview_run returns at once with the run and a note to call get_run", async () => {
    const { api, calls } = fakeApi();

    const result = await previewRun(api, { input: { field_id: "fld_1" } });

    expect(calls[0]?.arg).toEqual({ field_id: "fld_1" });
    expect(result).toMatchObject({
      ok: true,
      runId: "wfr_1",
      next: expect.stringContaining("get_run"),
    });
  });

  test("get_run passes the wait and says when the run has not finished", async () => {
    const { api, calls } = fakeApi({
      getRun: async () => ({
        ok: true,
        value: {
          id: "wfr_1",
          status: "running",
          triggerType: "preview",
          error: null,
          skippedReason: null,
          steps: [],
        },
      }),
    });

    const result = await getRun(api, { runId: "wfr_1", waitSeconds: 120 });

    expect(calls[0]?.arg).toEqual({ runId: "wfr_1", waitSeconds: 120 });
    expect(result).toMatchObject({ ok: true, next: expect.stringContaining("not finished") });
  });

  test("publish sends the note", async () => {
    const { api, calls } = fakeApi();

    expect(await publish(api, { note: "Adds the Slack message." })).toEqual({
      ok: true,
      revision: 2,
    });
    expect(calls[0]?.arg).toBe("Adds the Slack message.");
  });

  test("a refused publish returns its problems", async () => {
    const problems = [{ path: "triggers", message: "Add a trigger." }];

    const { api } = fakeApi({
      publish: async () => ({ ok: false, code: "invalid", message: "Refused.", problems }),
    });

    expect(await publish(api, { note: "First version." })).toMatchObject({
      ok: false,
      problems,
    });
  });
});
