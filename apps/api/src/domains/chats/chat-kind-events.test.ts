import { describe, expect, test } from "bun:test";
import { toolNamesInEvents } from "./chat-kind-events.ts";

const requested = (callId: string, name: string, kind = "tool") => ({
  type: "call.requested",
  data: { callId, owner: { runId: "run_1" }, capability: { kind, name }, input: {} },
});

const settled = (callId: string, outcome = "completed") => ({
  type: "call.settled",
  data: { callId, outcome },
});

describe("tool names in a session's events", () => {
  test("names each tool whose call completed, once", () => {
    expect(
      toolNamesInEvents([
        { type: "turn.started", data: { turnId: "t1" } },
        requested("c1", "web_search"),
        settled("c1"),
        requested("c2", "browser"),
        settled("c2"),
        requested("c3", "web_search"),
        settled("c3"),
      ]),
    ).toEqual(["web_search", "browser"]);
  });

  test("leaves out refused, unsettled and non-tool calls", () => {
    expect(
      toolNamesInEvents([
        requested("c1", "browser"),
        settled("c1", "rejected"),
        requested("c2", "publish_artifact"),
        requested("c3", "research-company", "skill"),
        settled("c3"),
      ]),
    ).toEqual([]);
  });

  test("skips events it can't read", () => {
    expect(
      toolNamesInEvents([
        null,
        "text",
        { $eve: "position", next: 4 },
        { type: "call.requested", data: { callId: 1 } },
        requested("c1", "connections__comp__read_web_page"),
        settled("c1"),
      ]),
    ).toEqual(["connections__comp__read_web_page"]);
  });
});
