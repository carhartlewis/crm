import { describe, expect, test } from "bun:test";
import {
  compareQuery,
  fillDecision,
  fillEstimateQuery,
  runDetailQuery,
  workflowDetailQuery,
  workflowKeys,
} from "./workflows.ts";

describe("workflow query keys", () => {
  test("every key holds the user and the workspace, under one root to invalidate", () => {
    const keys = [
      workflowDetailQuery("u1", "ws1", "wfk_1").queryKey,
      runDetailQuery("u1", "ws1", "wfk_1", "wfr_1").queryKey,
      compareQuery("u1", "ws1", "wfk_1").queryKey,
      fillEstimateQuery("u1", "ws1", "fld_1").queryKey,
    ];

    for (const key of keys) expect(key.slice(0, 3)).toEqual(["workflows", "u1", "ws1"]);
  });

  test("a workflow's reads sit under its detail key, so one invalidation refreshes them", () => {
    const detail = workflowKeys.detail("u1", "ws1", "wfk_1");

    for (const key of [
      workflowKeys.stepCode("u1", "ws1", "wfk_1", "load"),
      workflowKeys.versions("u1", "ws1", "wfk_1"),
      workflowKeys.compare("u1", "ws1", "wfk_1", "active"),
    ])
      expect(key.slice(0, detail.length)).toEqual([...detail]);
  });

  test("the chat is not under the detail key, so a refetch after an edit leaves it alone", () => {
    const detail = workflowKeys.detail("u1", "ws1", "wfk_1");
    const chat = workflowKeys.chat("u1", "ws1", "wfk_1");

    expect(chat.slice(0, 3)).toEqual(["workflows", "u1", "ws1"]);
    expect(chat.slice(0, detail.length)).not.toEqual([...detail]);
  });

  test("another user or workspace never shares a key", () => {
    expect(workflowKeys.detail("u1", "ws1", "wfk_1")).not.toEqual(
      workflowKeys.detail("u2", "ws1", "wfk_1"),
    );
    expect(fillEstimateQuery("u1", "ws1", "fld_1", true).queryKey).not.toEqual(
      fillEstimateQuery("u1", "ws1", "fld_1").queryKey,
    );
  });
});

describe("the fill's cost check", () => {
  test("starts at 50 or fewer, asks above, and refuses above the limit", () => {
    expect(fillDecision({ count: 0, max: 2000 })).toBe("nothing");
    expect(fillDecision({ count: 50, max: 2000 })).toBe("start");
    expect(fillDecision({ count: 51, max: 2000 })).toBe("confirm");
    expect(fillDecision({ count: 2000, max: 2000 })).toBe("confirm");
    expect(fillDecision({ count: 2001, max: 2000 })).toBe("too_many");
  });
});
