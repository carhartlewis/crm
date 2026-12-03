import { describe, expect, test } from "bun:test";
import type { CompCaller } from "./comp-caller.ts";
import { settlement } from "./workflow-settle.ts";

const step: CompCaller = {
  userId: "user_1",
  workspaceId: "ws_1",
  permissionMode: "auto",
  record: { kind: "company", id: "com_1" },
  origin: "workflow",
  workflowStep: { runId: "wfr_1", nodeKey: "research", itemIndex: null },
};

describe("settlement", () => {
  test("an agent step's session reports its step, session and outcome", () => {
    expect(settlement(step, "wrun_1", "completed")).toEqual({
      runId: "wfr_1",
      nodeKey: "research",
      itemIndex: null,
      sessionId: "wrun_1",
      outcome: "completed",
    });
  });

  test("an each item reports its index; a pause is reported as paused", () => {
    expect(
      settlement(
        { ...step, workflowStep: { runId: "wfr_1", nodeKey: "fill", itemIndex: 4 } },
        "wrun_2",
        "paused",
      ),
    ).toMatchObject({ nodeKey: "fill", itemIndex: 4, outcome: "paused" });
  });

  test("chats, sessions without a step and callers without a workspace settle nothing", () => {
    expect(
      settlement({ ...step, origin: "sheet", workflowStep: null }, "wrun_1", "completed"),
    ).toBeNull();
    expect(settlement({ ...step, workflowStep: null }, "wrun_1", "completed")).toBeNull();
    expect(settlement({ ...step, workspaceId: null }, "wrun_1", "completed")).toBeNull();
    expect(settlement(null, "wrun_1", "completed")).toBeNull();
  });
});
