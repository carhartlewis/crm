import type { ApiResult, ToolInfo, WorkflowApi, WorkflowView } from "../workflow-api.ts";

/** A workflow as the API shows it, for tests. */
export function workflowView(overrides: Partial<WorkflowView> = {}): WorkflowView {
  return {
    id: "wfk_000000000000000000000001",
    name: "Tell the owner about big deals",
    description: "",
    status: "draft",
    system: false,
    presetKey: null,
    canEdit: true,
    activeRevision: null,
    draftDiffers: true,
    definition: { nodes: [], edges: [], triggers: [], manual: null },
    problems: [],
    ...overrides,
  };
}

export const TOOLS: readonly ToolInfo[] = [
  {
    name: "get_company",
    description: "Read one company.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    readOnly: true,
    kind: "comp",
  },
  {
    name: "update_company",
    description: "Change a company's fields.",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    readOnly: false,
    kind: "comp",
  },
  {
    name: "send_message",
    description: "Send a Slack message.",
    inputSchema: { type: "object" },
    readOnly: false,
    kind: "app",
    connectionId: "con_slack",
    app: "Slack",
  },
];

const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });

const base: WorkflowApi = {
  getWorkflow: async () => ok(workflowView()),
  readStep: async (key) => ok({ key, code: "export default async function () {}\n", node: {} }),
  editDraft: async () => ok({ problems: [] }),
  undoDraft: async () => ok({ ok: true }),
  listTools: async () => ok(TOOLS),
  tryTool: async () => ok({ ok: true as const, output: { id: "com_1" } }),
  sdkTypes: async () => ok("interface Step {}\n"),
  preview: async () => ok({ runId: "wfr_1" }),
  getRun: async (query) =>
    ok({
      id: query.runId ?? "wfr_latest",
      status: "succeeded",
      triggerType: "preview",
      error: null,
      skippedReason: null,
      steps: [],
    }),
  publish: async () => ok({ revision: 2 }),
  pause: async () => ok({ status: "paused" }),
  resume: async () => ok({ status: "active" }),
};

/** One call the fake API saw: the method and its first argument. */
export interface FakeCall {
  readonly method: keyof WorkflowApi;
  readonly arg: Parameters<WorkflowApi[keyof WorkflowApi]>[0] | undefined;
}

/**
 * A fake {@link WorkflowApi}: each method answers from `overrides` or a plain success, and records
 * its call.
 */
export function fakeApi(overrides: Partial<WorkflowApi> = {}) {
  const calls: FakeCall[] = [];
  const impl: WorkflowApi = { ...base, ...overrides };

  const api: WorkflowApi = {
    getWorkflow: () => {
      calls.push({ method: "getWorkflow", arg: undefined });

      return impl.getWorkflow();
    },
    readStep: (key) => {
      calls.push({ method: "readStep", arg: key });

      return impl.readStep(key);
    },
    editDraft: (ops) => {
      calls.push({ method: "editDraft", arg: ops });

      return impl.editDraft(ops);
    },
    undoDraft: () => {
      calls.push({ method: "undoDraft", arg: undefined });

      return impl.undoDraft();
    },
    listTools: () => {
      calls.push({ method: "listTools", arg: undefined });

      return impl.listTools();
    },
    tryTool: (body) => {
      calls.push({ method: "tryTool", arg: body });

      return impl.tryTool(body);
    },
    sdkTypes: () => {
      calls.push({ method: "sdkTypes", arg: undefined });

      return impl.sdkTypes();
    },
    preview: (input) => {
      calls.push({ method: "preview", arg: input });

      return impl.preview(input);
    },
    getRun: (query) => {
      calls.push({ method: "getRun", arg: query });

      return impl.getRun(query);
    },
    publish: (note) => {
      calls.push({ method: "publish", arg: note });

      return impl.publish(note);
    },
    pause: () => {
      calls.push({ method: "pause", arg: undefined });

      return impl.pause();
    },
    resume: () => {
      calls.push({ method: "resume", arg: undefined });

      return impl.resume();
    },
  };

  return { api, calls };
}
