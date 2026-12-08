/**
 * One turn of a real eve 1.5 session stream, as `GET /eve/v1/session/:id/stream` returns it:
 * taken from a recorded eval run (the agent signs up on a page with the browser), with its second
 * tool call made a `publish_artifact` call and the long input streams cut short. The starter asks,
 * the agent reasons, browses, publishes an artifact and replies.
 */

const meta = (line: number, index: number, endOfLine: boolean, at: string) => ({
  at: `2026-12-02T19:23:${at}Z`,
  endOfLine,
  position: { index, line },
});

const turn = { turnId: "turn_0" };
const run = (runId: string) => ({ runId, turnId: "turn_0" });

export const BROWSER_CALL = "toolu_01N3iJDEJTBtN9AGyS6r3CYy";
export const ARTIFACT_CALL = "toolu_015PQovkjwvMBdPX3DUEMq7m";
export const DELIVERY = "3768d4d7-c126-45f4-a3f8-f5155a33113b";

export const ASKED = "Sign up at https://signup.example.com/ as Ada Lovelace and tell me the code.";
export const REPLY = "The sign-up worked. The code is **ZX-4417**.";
export const PAGE = '- paragraph\n  - StaticText "Welcome aboard. Your code is ZX-4417."';
export const ARTIFACT = { path: "sign-up.md", title: "Sign-up", data: "IyBTaWduLXVw" };

export const SESSION_EVENTS: readonly unknown[] = [
  {
    data: { runtime: { agentId: "comp", agentName: "comp", eveVersion: "1.5.0" } },
    type: "session.started",
    meta: meta(0, 0, false, "28.081"),
  },
  {
    data: {
      deliveryId: DELIVERY,
      principal: { id: "usr_eval_browser", type: "user" },
      source: { channel: "channel:eve" },
    },
    type: "delivery.admitted",
    meta: meta(0, 1, true, "28.081"),
  },
  {
    data: { cause: { deliveryId: DELIVERY }, follows: null, turnId: "turn_0" },
    type: "turn.started",
    scope: turn,
    meta: meta(1, 0, false, "28.082"),
  },
  {
    data: { deliveryId: DELIVERY, parts: [{ kind: "text", text: ASKED }], turnId: "turn_0" },
    type: "delivery.consumed",
    scope: turn,
    meta: meta(1, 1, true, "28.082"),
  },
  {
    data: { owner: { turnId: "turn_0" }, runId: "run_0" },
    type: "model.requested",
    scope: run("run_0"),
    meta: meta(2, 0, true, "28.104"),
  },
  {
    data: { attempt: 0, modelId: "anthropic/claude-haiku-5.5", runId: "run_0" },
    type: "model.started",
    scope: run("run_0"),
    meta: meta(3, 0, true, "28.106"),
  },
  {
    data: { delta: "", kind: "reasoning", partId: "run_0.0" },
    scope: run("run_0"),
    type: "content.delta",
    meta: meta(4, 0, true, "28.106"),
  },
  {
    data: { delta: "", partId: "run_0.0" },
    type: "content.delta",
    meta: meta(5, 0, true, "28.106"),
  },
  {
    data: { callId: BROWSER_CALL, delta: '{"steps": [{"', kind: "tool", name: "browser" },
    scope: run("run_0"),
    type: "call.input",
    meta: meta(6, 0, true, "28.106"),
  },
  {
    data: {
      callId: BROWSER_CALL,
      delta: 'action":"open","args":["https://signup.example.com/"]}]}',
    },
    type: "call.input",
    meta: meta(7, 0, true, "28.106"),
  },
  {
    data: {
      callId: BROWSER_CALL,
      capability: { kind: "tool", name: "browser" },
      input: { steps: [{ action: "open", args: ["https://signup.example.com/"] }] },
      owner: { runId: "run_0" },
    },
    type: "call.requested",
    scope: run("run_0"),
    meta: meta(8, 0, true, "29.676"),
  },
  {
    data: { callId: BROWSER_CALL },
    type: "call.started",
    scope: run("run_0"),
    meta: meta(9, 0, true, "29.698"),
  },
  {
    data: { callId: BROWSER_CALL, outcome: "completed", output: PAGE },
    type: "call.settled",
    scope: run("run_0"),
    meta: meta(10, 0, true, "36.572"),
  },
  {
    data: { finishReason: "tool-calls", outcome: "completed", runId: "run_0" },
    type: "model.settled",
    scope: run("run_0"),
    meta: meta(11, 0, false, "36.578"),
  },
  {
    data: {
      kind: "model",
      owner: { runId: "run_0" },
      usage: { inputTokens: 15338, outputTokens: 224 },
    },
    type: "usage.recorded",
    scope: run("run_0"),
    meta: meta(11, 1, true, "36.578"),
  },
  {
    data: { owner: { turnId: "turn_0" }, runId: "run_1" },
    type: "model.requested",
    scope: run("run_1"),
    meta: meta(12, 0, true, "36.615"),
  },
  {
    data: { attempt: 0, modelId: "anthropic/claude-haiku-5.5", runId: "run_1" },
    type: "model.started",
    scope: run("run_1"),
    meta: meta(13, 0, true, "36.618"),
  },
  {
    data: {
      callId: ARTIFACT_CALL,
      delta: '{"path":"sign-up.md"}',
      kind: "tool",
      name: "publish_artifact",
    },
    scope: run("run_1"),
    type: "call.input",
    meta: meta(14, 0, true, "36.700"),
  },
  {
    data: {
      callId: ARTIFACT_CALL,
      capability: { kind: "tool", name: "publish_artifact" },
      input: { path: "sign-up.md", title: "Sign-up" },
      owner: { runId: "run_1" },
    },
    type: "call.requested",
    scope: run("run_1"),
    meta: meta(15, 0, true, "37.818"),
  },
  {
    data: { callId: ARTIFACT_CALL },
    type: "call.started",
    scope: run("run_1"),
    meta: meta(16, 0, true, "37.844"),
  },
  {
    data: { callId: ARTIFACT_CALL, outcome: "completed", output: ARTIFACT },
    type: "call.settled",
    scope: run("run_1"),
    meta: meta(17, 0, true, "38.100"),
  },
  {
    data: { finishReason: "tool-calls", outcome: "completed", runId: "run_1" },
    type: "model.settled",
    scope: run("run_1"),
    meta: meta(18, 0, false, "38.152"),
  },
  {
    data: {
      kind: "model",
      owner: { runId: "run_1" },
      usage: { inputTokens: 15801, outputTokens: 167 },
    },
    type: "usage.recorded",
    scope: run("run_1"),
    meta: meta(18, 1, true, "38.152"),
  },
  {
    data: { owner: { turnId: "turn_0" }, runId: "run_2" },
    type: "model.requested",
    scope: run("run_2"),
    meta: meta(19, 0, true, "38.182"),
  },
  {
    data: { attempt: 0, modelId: "anthropic/claude-haiku-5.5", runId: "run_2" },
    type: "model.started",
    scope: run("run_2"),
    meta: meta(20, 0, true, "38.187"),
  },
  {
    data: { delta: "The sign-up worked. ", kind: "text", partId: "run_2.0" },
    scope: run("run_2"),
    type: "content.delta",
    meta: meta(21, 0, true, "38.187"),
  },
  {
    data: { delta: "The code is **ZX-4417**.", partId: "run_2.0" },
    type: "content.delta",
    meta: meta(22, 0, true, "38.187"),
  },
  {
    data: { kind: "text", partId: "run_2.0", phase: "reply", runId: "run_2", value: REPLY },
    type: "content.completed",
    scope: run("run_2"),
    meta: meta(23, 0, true, "39.116"),
  },
  {
    data: { finishReason: "stop", outcome: "completed", runId: "run_2" },
    type: "model.settled",
    scope: run("run_2"),
    meta: meta(24, 0, false, "39.117"),
  },
  {
    data: {
      kind: "model",
      owner: { runId: "run_2" },
      usage: { inputTokens: 16301, outputTokens: 39 },
    },
    type: "usage.recorded",
    scope: run("run_2"),
    meta: meta(24, 1, true, "39.117"),
  },
  {
    data: { outcome: "completed", reply: ["run_2.0"], turnId: "turn_0" },
    type: "turn.settled",
    scope: turn,
    meta: meta(25, 0, false, "39.121"),
  },
  {
    data: { deliveryId: DELIVERY, outcome: "handled", turnId: "turn_0" },
    type: "delivery.settled",
    meta: meta(25, 1, true, "39.121"),
  },
];
