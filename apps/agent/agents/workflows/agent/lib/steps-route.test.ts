import { describe, expect, test } from "bun:test";
import type { InvokeToolFn, InvokeToolOptions } from "eve/channels";
import { compProxy } from "../../../../shared/comp-auth.ts";
import { handleRunStep, RUN_STEP_TOOL } from "./steps-route.ts";

const secret = "s".repeat(40);
const auth = compProxy(secret);
const body = { runId: "wfr_1", nodeKey: "load", code: "export default () => 1" };

const request = (headers: Record<string, string>, payload: string = JSON.stringify(body)) =>
  new Request("http://agent.test/eve/v1/steps/run", { method: "POST", headers, body: payload });

/** An `invokeTool` that records its calls and answers with `result`. */
function fakeInvoke(result: Awaited<ReturnType<InvokeToolFn>>) {
  const calls: { name: string; input: unknown; options: InvokeToolOptions }[] = [];

  const invokeTool: InvokeToolFn = async (name, input, options) => {
    calls.push({ name, input, options });

    return result;
  };

  return { invokeTool, calls };
}

const completed = {
  outcome: "completed",
  output: { envelope: { status: "ok" } },
  modelOutput: { type: "json", value: null },
} as const;

describe("handleRunStep", () => {
  test("runs the step as the API, in a session keyed by run and step", async () => {
    const { invokeTool, calls } = fakeInvoke(completed);

    const response = await handleRunStep(request({ authorization: `Bearer ${secret}` }), {
      auth,
      invokeTool,
      now: () => 1_234,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      outcome: "completed",
      output: { envelope: { status: "ok" } },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe(RUN_STEP_TOOL);
    // The arrival time goes with the step, so its limit counts the sandbox's start.
    expect(calls[0]?.input).toEqual({ ...body, receivedAt: 1_234 });
    expect(calls[0]?.options.key).toBe("wfr_1:load");
    expect(calls[0]?.options.auth.principalId).toBe("comp-api");
  });

  test("leaves Docker invocations unkeyed", async () => {
    const { invokeTool, calls } = fakeInvoke(completed);

    const response = await handleRunStep(request({ authorization: `Bearer ${secret}` }), {
      auth,
      invokeTool,
      ephemeral: true,
    });

    expect(response.status).toBe(200);
    expect(calls[0]?.options).not.toHaveProperty("key");
  });

  test("replaces an arrival time the caller sent with its own", async () => {
    const { invokeTool, calls } = fakeInvoke(completed);

    await handleRunStep(
      request(
        { authorization: `Bearer ${secret}` },
        JSON.stringify({ ...body, receivedAt: 9_999_999_999_999 }),
      ),
      { auth, invokeTool, now: () => 1_234 },
    );

    expect(calls[0]?.input).toEqual({ ...body, receivedAt: 1_234 });
  });

  test("refuses a caller without the secret", async () => {
    const { invokeTool, calls } = fakeInvoke(completed);

    const response = await handleRunStep(request({ authorization: "Bearer wrong" }), {
      auth,
      invokeTool,
    });

    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  test("refuses a request forwarded for a member: steps never run as a person", async () => {
    const { invokeTool, calls } = fakeInvoke(completed);

    const response = await handleRunStep(
      request({ authorization: `Bearer ${secret}`, "x-comp-user-id": "user_1" }),
      { auth, invokeTool },
    );

    expect(response.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test("refuses a body without a run and a step", async () => {
    const { invokeTool } = fakeInvoke(completed);
    const headers = { authorization: `Bearer ${secret}` };

    expect((await handleRunStep(request(headers, "not json"), { auth, invokeTool })).status).toBe(
      400,
    );
    expect(
      (
        await handleRunStep(request(headers, JSON.stringify({ runId: "wfr_1" })), {
          auth,
          invokeTool,
        })
      ).status,
    ).toBe(400);
  });

  test("refuses keys that are not safe path segments before any session opens", async () => {
    const { invokeTool, calls } = fakeInvoke(completed);
    const headers = { authorization: `Bearer ${secret}` };
    const bad = JSON.stringify({ ...body, nodeKey: "../load" });

    expect((await handleRunStep(request(headers, bad), { auth, invokeTool })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test("keys an each step's item by its index, so items never share a sandbox", async () => {
    const { invokeTool, calls } = fakeInvoke(completed);
    const headers = { authorization: `Bearer ${secret}` };

    await handleRunStep(request(headers, JSON.stringify({ ...body, itemIndex: 7 })), {
      auth,
      invokeTool,
    });

    expect(calls[0]?.options.key).toBe("wfr_1:load:7");
  });

  test("passes on a failed or rejected call for the engine to judge", async () => {
    const headers = { authorization: `Bearer ${secret}` };

    const failed = fakeInvoke({
      outcome: "failed",
      error: { code: "TOOL_FAILED", message: "sandbox gone" },
    });

    expect(
      await (await handleRunStep(request(headers), { auth, invokeTool: failed.invokeTool })).json(),
    ).toMatchObject({ outcome: "failed", error: { message: "sandbox gone" } });

    const rejected = fakeInvoke({ outcome: "rejected", reason: "approval-required" });

    expect(
      await (
        await handleRunStep(request(headers), { auth, invokeTool: rejected.invokeTool })
      ).json(),
    ).toEqual({ outcome: "rejected", reason: "approval-required" });
  });
});
