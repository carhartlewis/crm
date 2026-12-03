import { describe, expect, test } from "bun:test";
import { verifyAgentToken } from "@comp/core/auth/agent-token";
import { apiForCaller, NoWorkflowError, apiForTurn } from "./editor-api.ts";
import { workflowView } from "./testing/fake-api.ts";
import { createWorkflowApi, type Fetch, WorkflowApiError } from "./workflow-api.ts";

const SECRET = "s".repeat(40);
const WORKFLOW = "wfk_000000000000000000000001";
const caller = { userId: "usr_1", workspaceId: "ws_1", workflowId: WORKFLOW };

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

function recorder(answer: (url: string) => Response) {
  const sent: Sent[] = [];

  const send: Fetch = async (url, init) => {
    sent.push({ url, init });

    return answer(url);
  };

  return { sent, send };
}

type Body = Parameters<typeof Response.json>[0];

const json = (body: Body, status = 200) => Response.json(body, { status });

const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

const secretToken = async () => "comp1.secret-token";

const failing = (send: Fetch) =>
  createWorkflowApi({
    baseUrl: "http://api.test",
    workflowId: WORKFLOW,
    token: secretToken,
    fetch: send,
  });

describe("the API client", () => {
  test("calls the workflow's route with a workflow-editor token for the member", async () => {
    const { sent, send } = recorder(() => json(workflowView()));
    const api = apiForCaller(caller, { secret: SECRET, baseUrl: "http://api.test", fetch: send });

    const result = await api.getWorkflow();

    expect(result).toEqual({ ok: true, value: workflowView() });
    expect(sent[0]?.url).toBe(`http://api.test/api/agent/workflows/${WORKFLOW}`);
    expect(sent[0]?.init.method).toBe("GET");

    const token = header(sent[0]?.init ?? {}, "authorization")?.replace("Bearer ", "") ?? "";

    expect(await verifyAgentToken(SECRET, token)).toMatchObject({
      userId: "usr_1",
      workspaceId: "ws_1",
      origin: "workflow-editor",
      record: { kind: "workflow", id: WORKFLOW },
    });
  });

  test("posts draft ops as JSON and drops the txid", async () => {
    const { sent, send } = recorder(() => json({ ok: true, problems: [], txid: "123" }));
    const api = apiForCaller(caller, { secret: SECRET, baseUrl: "http://api.test", fetch: send });

    const result = await api.editDraft([{ op: "remove_step", key: "load" }]);

    expect(result).toEqual({ ok: true, value: { problems: [] } });
    expect(sent[0]?.url).toEndWith("/draft");
    expect(header(sent[0]?.init ?? {}, "content-type")).toBe("application/json");
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({
      ops: [{ op: "remove_step", key: "load" }],
    });
  });

  test("a 403 is a forbidden refusal with the API's message", async () => {
    const { send } = recorder(() =>
      json({ message: "Only an owner or admin can change it.", code: "forbidden" }, 403),
    );

    const api = createWorkflowApi({
      baseUrl: "http://api.test",
      workflowId: WORKFLOW,
      token: async () => "comp1.x",
      fetch: send,
    });

    expect(await api.pause()).toEqual({
      ok: false,
      code: "forbidden",
      message: "Only an owner or admin can change it.",
    });
  });

  test("a 400 publish keeps its problems, and a body without a code takes it from the status", async () => {
    const problems = [{ path: "triggers", message: "Add a trigger." }];
    const { send } = recorder(() => json({ problems }, 400));

    const api = createWorkflowApi({
      baseUrl: "http://api.test",
      workflowId: WORKFLOW,
      token: async () => "comp1.x",
      fetch: send,
    });

    expect(await api.publish("First.")).toMatchObject({ ok: false, code: "invalid", problems });
  });

  test("a 409 is a conflict", async () => {
    const { send } = recorder(() => new Response("busy", { status: 409 }));

    const api = createWorkflowApi({
      baseUrl: "http://api.test",
      workflowId: WORKFLOW,
      token: async () => "comp1.x",
      fetch: send,
    });

    expect(await api.undoDraft()).toMatchObject({ ok: false, code: "conflict" });
  });

  test("a 500, a dropped connection or an answer of the wrong shape throws without the token", async () => {
    const answers: Fetch[] = [
      async () => new Response("no", { status: 500 }),
      async () => {
        throw new TypeError("connection reset");
      },
      async () => json({ name: 1 }),
    ];

    const results = await Promise.allSettled(answers.map((send) => failing(send).getWorkflow()));

    for (const result of results) {
      expect(result.status).toBe("rejected");

      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(WorkflowApiError);
        expect(String(result.reason)).not.toContain("secret-token");
      }
    }
  });

  test("get_run waits on the server and reads the latest preview", async () => {
    const run = {
      id: "wfr_1",
      status: "succeeded",
      triggerType: "preview",
      error: null,
      skippedReason: null,
      steps: [
        {
          key: "load",
          name: "Load",
          status: "succeeded",
          error: null,
          log: "",
          output: { a: 1 },
          wouldDo: [],
          items: { succeeded: 3, failed: 0, total: 3 },
        },
      ],
    };

    const { sent, send } = recorder(() => json(run));

    const api = createWorkflowApi({
      baseUrl: "http://api.test",
      workflowId: WORKFLOW,
      token: async () => "comp1.x",
      fetch: send,
    });

    expect(await api.getRun({ preview: true, waitSeconds: 500 })).toEqual({ ok: true, value: run });
    await api.getRun({ runId: "wfr_1" });

    expect(sent[0]?.url).toEndWith(`/${WORKFLOW}/runs/latest?preview=1&waitSeconds=120`);
    expect(sent[1]?.url).toEndWith(`/${WORKFLOW}/runs/wfr_1`);
  });

  test("try-tool answers approval_required as a value", async () => {
    const { send } = recorder(() =>
      json({ ok: false, code: "approval_required", message: "It writes." }),
    );

    const api = createWorkflowApi({
      baseUrl: "http://api.test",
      workflowId: WORKFLOW,
      token: async () => "comp1.x",
      fetch: send,
    });

    expect(await api.tryTool({ tool: "update_company", input: {} })).toEqual({
      ok: true,
      value: { ok: false, code: "approval_required", message: "It writes." },
    });
  });
});

describe("the turn's caller", () => {
  test("a turn with no workflow cannot reach the API", () => {
    const ctx = {
      session: {
        auth: {
          current: {
            authenticator: "comp-proxy",
            principalType: "user" as const,
            principalId: "usr_1",
            attributes: { workspaceId: "ws_1" },
          },
        },
      },
    };

    expect(() => apiForTurn(ctx)).toThrow(NoWorkflowError);
  });
});
