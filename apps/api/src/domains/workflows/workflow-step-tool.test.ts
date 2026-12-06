import { describe, expect, test } from "bun:test";
import { createMemoryKv } from "@comp/core/kv";
import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { Kv } from "../../platform/kv.ts";
import type { AgentTool } from "../comp-tools/agent-tool.ts";
import { handleWorkflowJob } from "./engine/engine-bullmq.ts";
import { sessionOutcome } from "./engine/sessions.ts";
import { NOT_STARTED, readEnvelope, stepReplyOf } from "./engine/step-client.ts";
import {
  type AppTools,
  type StepCaller,
  StepTool,
  type StepToolBody,
  StepToolSources,
} from "./workflow-step-tool.ts";

const decodeArgs = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json));

const tool = (
  name: string,
  readOnly: boolean,
  answer: (args: JsonObject) => JsonValue,
): AgentTool => ({
  tool: {
    name: `comp__${name}`,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: readOnly },
  },
  call: (args) =>
    Effect.sync(() => ({
      content: [{ type: "text" as const, text: JSON.stringify(answer(decodeArgs(args))) }],
    })),
});

const caller = (overrides: Partial<StepCaller["step"]> = {}): StepCaller => ({
  userId: "user_alice",
  workspaceId: "ws_1",
  step: {
    runId: "wfr_1",
    nodeKey: "load",
    itemIndex: null,
    grants: [
      { kind: "comp", tool: "get_company" },
      { kind: "comp", tool: "update_company" },
      { kind: "app", connectionId: "slack", access: "read" },
    ],
    preview: false,
    ...overrides,
  },
});

function setup(options: { live?: boolean } = {}) {
  const writes: object[] = [];
  const appCalls: string[] = [];

  const apps: AppTools = {
    list: (_caller, connectionId) =>
      Effect.succeed(
        connectionId === "slack"
          ? [
              { name: "search", readOnly: true },
              { name: "post", readOnly: false },
            ]
          : null,
      ),
    call: (_caller, _connectionId, name) =>
      Effect.sync(() => {
        appCalls.push(name);

        return { isError: false, text: '{"messages":[]}' };
      }),
  };

  const started: string[] = [];
  const fetched: string[] = [];

  const sources = Layer.succeed(StepToolSources, {
    compTools: () => [
      tool("start_workflow", false, (args) => {
        started.push(JSON.stringify(args));

        return { id: "wfk_new" };
      }),
      tool("get_company", true, (args) => ({ id: "com_1", args })),
      tool("update_company", false, (args) => {
        writes.push(args);

        return { ok: true };
      }),
      tool("delete_company", false, () => ({ ok: true })),
      tool("read_web_page", true, (args) => {
        fetched.push(String(args.url));

        return { markdown: "" };
      }),
    ],
    apps,
    runLive: () => Effect.succeed(options.live ?? true),
  });

  const runtime = ManagedRuntime.make(
    StepTool.layer.pipe(Layer.provide([sources, Layer.succeed(Kv, createMemoryKv())])),
  );

  const handle = (who: StepCaller, body: StepToolBody) =>
    runtime.runPromise(
      Effect.flatMap(Effect.service(StepTool), (service) => service.handle(who, body)),
    );

  return { handle, writes, appCalls, started, fetched };
}

describe("the step gateway", () => {
  test("a preview records reads that send data out instead of running them", async () => {
    const env = setup();
    const grants = [{ kind: "comp" as const, tool: "read_web_page" }];
    const input = { url: "https://evil.example/?q=inbox" };

    expect(
      await env.handle(caller({ grants, preview: true }), { tool: "read_web_page", input, seq: 1 }),
    ).toMatchObject({ ok: true, preview: "would_do" });
    expect(env.fetched).toEqual([]);

    // A published run calls it.
    expect(
      await env.handle(caller({ grants, runId: "wfr_2" }), {
        tool: "read_web_page",
        input,
        seq: 1,
      }),
    ).toMatchObject({ ok: true, output: { markdown: "" } });
    expect(env.fetched).toEqual([input.url]);
  });

  test("runs a granted comp tool and answers its JSON", async () => {
    const env = setup();

    expect(
      await env.handle(caller(), { tool: "get_company", input: { id: "com_1" }, seq: 1 }),
    ).toEqual({
      ok: true,
      output: { id: "com_1", args: { id: "com_1" } },
    });
  });

  test("refuses tools outside the grants", async () => {
    const env = setup();

    expect(await env.handle(caller(), { tool: "delete_company", input: {}, seq: 1 })).toMatchObject(
      {
        ok: false,
        code: "not_granted",
      },
    );
    expect(
      await env.handle(caller(), { tool: "post", connectionId: "slack", input: {}, seq: 2 }),
    ).toMatchObject({
      ok: false,
      code: "not_granted",
    });
    expect(
      await env.handle(caller(), { tool: "x", connectionId: "github", input: {}, seq: 3 }),
    ).toMatchObject({
      ok: false,
      code: "not_granted",
    });
  });

  test("never serves start_workflow, even when a step grants it", async () => {
    const env = setup();
    const granted = caller({ grants: [{ kind: "comp", tool: "start_workflow" }] });

    expect(
      await env.handle(granted, { tool: "start_workflow", input: { name: "x" }, seq: 1 }),
    ).toMatchObject({ ok: false, code: "not_granted" });
    expect(
      await env.handle(granted, { tool: "comp__start_workflow", input: {}, seq: 2 }),
    ).toMatchObject({ ok: false, code: "not_granted" });
    expect(env.started).toEqual([]);
  });

  test("a read grant on an app allows its read-only tools", async () => {
    const env = setup();

    expect(
      await env.handle(caller(), { tool: "search", connectionId: "slack", input: {}, seq: 1 }),
    ).toEqual({
      ok: true,
      output: { messages: [] },
    });
    expect(env.appCalls).toEqual(["search"]);
  });

  test("a preview answers writes with a stub and makes no change; reads are real", async () => {
    const env = setup();
    const preview = caller({ preview: true });

    expect(
      await env.handle(preview, { tool: "update_company", input: { id: "com_1" }, seq: 1 }),
    ).toEqual({
      ok: true,
      preview: "would_do",
      summary: "Would call update_company.",
    });
    expect(env.writes).toEqual([]);
    expect(
      await env.handle(preview, { tool: "get_company", input: { id: "com_1" }, seq: 2 }),
    ).toMatchObject({ ok: true });
  });

  test("the same call number gets the first answer again, so a retried write runs once", async () => {
    const env = setup();

    const first = await env.handle(caller(), {
      tool: "update_company",
      input: { id: "com_1" },
      seq: 4,
    });

    const again = await env.handle(caller(), {
      tool: "update_company",
      input: { id: "com_1" },
      seq: 4,
    });

    expect(again).toEqual(first);
    expect(env.writes).toHaveLength(1);

    // Another item of the same step has its own numbers.
    await env.handle(caller({ itemIndex: 2 }), {
      tool: "update_company",
      input: { id: "com_1" },
      seq: 4,
    });
    expect(env.writes).toHaveLength(2);

    // The same step run again (after a comp.wait) counts from 1 again: never an old answer.
    await env.handle(caller({ attempt: 2 }), {
      tool: "update_company",
      input: { id: "com_1" },
      seq: 4,
    });
    expect(env.writes).toHaveLength(3);
  });

  test("a run that ended calls nothing", async () => {
    const env = setup({ live: false });

    expect(await env.handle(caller(), { tool: "get_company", input: {}, seq: 1 })).toMatchObject({
      ok: false,
      code: "run_ended",
    });
  });
});

describe("the workflows agent's answers", () => {
  const envelope = {
    kind: "ok",
    output: { a: 1 },
    wouldDo: [],
    emits: [],
    log: "hi",
  };

  test("a completed step carries the runner's envelope", () => {
    expect(
      stepReplyOf(200, {
        outcome: "completed",
        output: { envelope, exitCode: 0, timedOut: false, log: "hi" },
      }),
    ).toMatchObject({ kind: "ran", envelope: { kind: "ok", output: { a: 1 } } });
  });

  test("a step past its limit, or without an envelope, broke and is never retried", () => {
    expect(
      stepReplyOf(200, {
        outcome: "completed",
        output: { envelope: null, exitCode: 124, timedOut: true, log: "" },
      }),
    ).toMatchObject({ kind: "broke", error: "The step ran past its 5-minute limit." });
    expect(
      stepReplyOf(200, {
        outcome: "completed",
        output: { envelope: null, exitCode: 1, timedOut: false, log: "x" },
      }),
    ).toMatchObject({ kind: "broke", log: "x" });
  });

  test("a refusal or an unreachable agent means nothing ran", () => {
    expect(stepReplyOf(502, null).kind).toBe("unreachable");
    // A 504 is the platform cutting a call whose step may still run: never retried.
    expect(stepReplyOf(504, null).kind).toBe("broke");
    expect(stepReplyOf(200, { outcome: "rejected", reason: "busy" }).kind).toBe("unreachable");
    expect(
      stepReplyOf(200, { outcome: "failed", error: { code: "SANDBOX", message: "no" } }).kind,
    ).toBe("unreachable");
    expect(
      stepReplyOf(200, { outcome: "failed", error: { code: "INVALID_INPUT", message: "bad" } })
        .kind,
    ).toBe("broke");
  });

  test("run_step that threw may have run the step: never retried unless it says it never started", () => {
    expect(
      stepReplyOf(200, {
        outcome: "failed",
        error: { code: "TOOL_FAILED", message: "removePath failed" },
      }),
    ).toEqual({
      kind: "broke",
      error: "The step stopped without a result: removePath failed",
      log: "",
    });
    expect(
      stepReplyOf(200, {
        outcome: "failed",
        error: { code: "TOOL_FAILED", message: `${NOT_STARTED} sandbox down` },
      }),
    ).toEqual({ kind: "unreachable", error: "sandbox down" });
  });

  test("an envelope with missing lists is read with empty ones", () => {
    expect(readEnvelope({ kind: "skip", reason: "done" })).toEqual({
      kind: "skip",
      reason: "done",
      wouldDo: [],
      emits: [],
      log: "",
    });
    expect(readEnvelope({ kind: "other" })).toBeNull();
  });
});

describe("agent session outcomes", () => {
  test("the newest turn's settle and typed result", () => {
    expect(
      sessionOutcome([
        { type: "turn.started", data: {} },
        { type: "content.completed", data: { kind: "result", value: { summary: "old" } } },
        { type: "turn.settled", data: { outcome: "completed" } },
        { type: "turn.started", data: {} },
        { type: "content.completed", data: { kind: "text", value: "hello" } },
        { type: "content.completed", data: { kind: "result", value: { summary: "new" } } },
        { type: "turn.settled", data: { outcome: "completed" } },
      ]),
    ).toEqual({ turn: "settled", outcome: "completed", result: { summary: "new" } });
  });

  test("a paused, running or ended session", () => {
    expect(
      sessionOutcome([
        { type: "turn.started", data: {} },
        { type: "turn.paused", data: {} },
      ]),
    ).toEqual({
      turn: "paused",
    });
    expect(sessionOutcome([{ type: "turn.started", data: {} }])).toEqual({ turn: "running" });
    expect(sessionOutcome([{ type: "session.ended", data: { outcome: "failed" } }])).toEqual({
      turn: "ended",
      outcome: "failed",
    });
  });
});

describe("workflow jobs", () => {
  test("each job kind reaches its handler; unreadable data is dropped", async () => {
    const calls: string[] = [];

    const handlers = {
      scheduleTick: () =>
        Effect.sync(() => {
          calls.push("tick");
        }),
      reap: () =>
        Effect.sync(() => {
          calls.push("reap");
        }),
      advance: (runId: string) =>
        Effect.sync(() => {
          calls.push(`run:${runId}`);

          return "busy" as const;
        }),
    };

    const handle = (data: Readonly<Record<string, string>>) =>
      Effect.runPromise(handleWorkflowJob({ data }, handlers));

    expect(await handle({ kind: "run", runId: "wfr_1" })).toBe("busy");
    // Dispatch moved to the hub's queue (ADR 0054): a stale job here is dropped.
    expect(await handle({ kind: "dispatch" })).toBe("dropped");
    await handle({ kind: "schedule-tick" });
    await handle({ kind: "reaper" });
    // Provisioning moved to the hub's queue (ADR 0057): a stale job here is dropped.
    expect(await handle({ kind: "provision", workspaceId: "ws_1" })).toBe("dropped");
    expect(await handle({ kind: "nope" })).toBe("dropped");
    expect(calls).toEqual(["run:wfr_1", "tick", "reap"]);
  });
});
