import { describe, expect, test } from "bun:test";
import { compProxy } from "./comp-auth.ts";

const secret = "s".repeat(40);

const request = (headers: Record<string, string>) =>
  new Request("http://agent.test/eve/v1/session/ses_1", { headers });

describe("compProxy", () => {
  test("maps the caller the API names to the eve user", async () => {
    const auth = await compProxy(secret)(
      request({
        authorization: `Bearer ${secret}`,
        "x-comp-user-id": "user_1",
        "x-comp-user-name": encodeURIComponent("Zoë Smith"),
        "x-comp-user-email": "zoe%40example.com",
        "x-comp-workspace-id": "ws_1",
      }),
    );

    expect(auth).toEqual({
      authenticator: "comp-proxy",
      principalType: "user",
      principalId: "user_1",
      subject: "zoe@example.com",
      attributes: { name: "Zoë Smith", email: "zoe@example.com", workspaceId: "ws_1" },
    });
  });

  test("a workflow session the engine started carries its step", async () => {
    const headers = {
      authorization: `Bearer ${secret}`,
      "x-comp-user-id": "user_1",
      "x-comp-workspace-id": "ws_1",
      "x-comp-workflow-run": "wfr_1",
      "x-comp-workflow-node": "research",
      "x-comp-workflow-item": "2",
    };

    const workflow = await compProxy(secret)(request({ ...headers, "x-comp-origin": "workflow" }));
    const chat = await compProxy(secret)(request(headers));

    expect(workflow?.attributes).toMatchObject({
      origin: "workflow",
      workflowRun: "wfr_1",
      workflowNode: "research",
      workflowItem: "2",
    });
    expect(chat?.attributes).not.toHaveProperty("workflowRun");
    expect(chat?.attributes).not.toHaveProperty("origin");
  });

  test("the API without a user is a service caller", async () => {
    expect(await compProxy(secret)(request({ authorization: `Bearer ${secret}` }))).toEqual({
      authenticator: "comp-proxy",
      principalType: "service",
      principalId: "comp-api",
      attributes: {},
    });
  });

  test("refuses a wrong secret, a missing one, and browser cookies", async () => {
    const headers = { "x-comp-user-id": "user_1" };

    expect(
      await compProxy(secret)(request({ ...headers, authorization: "Bearer nope" })),
    ).toBeNull();
    expect(await compProxy(secret)(request({ ...headers, cookie: "session=abc" }))).toBeNull();
  });

  test("refuses everything when the agent has no secret or a short one", async () => {
    const authorization = "Bearer short";

    expect(await compProxy(undefined)(request({ authorization }))).toBeNull();
    expect(await compProxy("short")(request({ authorization }))).toBeNull();
  });
});
