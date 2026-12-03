import { describe, expect, test } from "bun:test";
import { turnCaller, WORKFLOW_HEADER, workflowCaller, workflowProxy } from "./caller.ts";

const SECRET = "s".repeat(40);
const WORKFLOW = "wfk_000000000000000000000001";
const OTHER_WORKFLOW = "wfk_000000000000000000000002";

const request = (headers: Record<string, string>) =>
  new Request("http://agent.test/eve/v1/session", {
    headers: { authorization: `Bearer ${SECRET}`, ...headers },
  });

const member = { "x-comp-user-id": "usr_1", "x-comp-workspace-id": "ws_1" };

describe("the workflow chat's caller", () => {
  test("the proxy adds the workflow from the API's header", async () => {
    const auth = await workflowProxy(SECRET)(request({ ...member, [WORKFLOW_HEADER]: WORKFLOW }));

    expect(auth?.attributes).toMatchObject({ workspaceId: "ws_1", workflowId: WORKFLOW });
    expect(workflowCaller(auth)).toEqual({
      userId: "usr_1",
      workspaceId: "ws_1",
      workflowId: WORKFLOW,
    });
  });

  test("a bad or missing workflow header leaves the chat with no workflow", async () => {
    const auths = await Promise.all(
      [member, { ...member, [WORKFLOW_HEADER]: "../wfk_1" }].map((headers) =>
        workflowProxy(SECRET)(request(headers)),
      ),
    );

    for (const auth of auths) {
      expect(auth?.principalId).toBe("usr_1");
      expect(workflowCaller(auth)).toBeNull();
    }
  });

  test("a wrong secret, the API itself and a caller with no workspace get no caller", async () => {
    const wrong = await workflowProxy(SECRET)(
      new Request("http://agent.test", { headers: { authorization: "Bearer nope" } }),
    );

    const service = await workflowProxy(SECRET)(request({ [WORKFLOW_HEADER]: WORKFLOW }));

    const noWorkspace = await workflowProxy(SECRET)(
      request({ "x-comp-user-id": "usr_1", [WORKFLOW_HEADER]: WORKFLOW }),
    );

    expect(wrong).toBeNull();
    expect(service?.principalType).toBe("service");
    expect(workflowCaller(service)).toBeNull();
    expect(workflowCaller(noWorkspace)).toBeNull();
  });

  test("a turn keeps the workflow its session started with", async () => {
    const proxy = workflowProxy(SECRET);
    const first = await proxy(request({ ...member, [WORKFLOW_HEADER]: WORKFLOW }));
    const same = await proxy(request({ ...member, [WORKFLOW_HEADER]: WORKFLOW }));
    const other = await proxy(request({ ...member, [WORKFLOW_HEADER]: OTHER_WORKFLOW }));

    const otherWorkspace = await proxy(
      request({ ...member, "x-comp-workspace-id": "ws_2", [WORKFLOW_HEADER]: WORKFLOW }),
    );

    expect(turnCaller({ current: same, initiator: first })?.workflowId).toBe(WORKFLOW);
    expect(turnCaller({ current: other, initiator: first })).toBeNull();
    expect(turnCaller({ current: otherWorkspace, initiator: first })).toBeNull();
    // A session eve started without a user caller keeps the turn's own workflow.
    expect(turnCaller({ current: other, initiator: null })?.workflowId).toBe(OTHER_WORKFLOW);
    expect(turnCaller({ current: other })?.workflowId).toBe(OTHER_WORKFLOW);
  });
});
