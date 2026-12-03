import { describe, expect, test } from "bun:test";
import { compCaller } from "./comp-caller.ts";

/** The record a chat from Comp AI names, as the agent reads it. */
const recordFrom = (recordKind: string, recordId: string) =>
  compCaller({
    authenticator: "comp-proxy",
    principalType: "user",
    principalId: "user_1",
    attributes: { workspaceId: "ws_1", recordKind, recordId },
  })?.record;

/** The workflow step a session runs, as the agent reads it from its attributes. */
const stepOf = (attributes: Readonly<Record<string, string>>) =>
  compCaller({
    authenticator: "comp-proxy",
    principalType: "user",
    principalId: "user_1",
    attributes: { workspaceId: "ws_1", ...attributes },
  })?.workflowStep;

const originOf = (attributes: Readonly<Record<string, string>>) =>
  compCaller({
    authenticator: "comp-proxy",
    principalType: "user",
    principalId: "user_1",
    attributes: { workspaceId: "ws_1", ...attributes },
  })?.origin;

describe("compCaller", () => {
  test("a chat from Comp AI carries its workspace", () => {
    expect(
      compCaller({
        authenticator: "comp-proxy",
        principalType: "user",
        principalId: "user_1",
        attributes: {
          name: "Ana",
          email: "ana@example.com",
          workspaceId: "ws_1",
          permissionMode: "bypass",
        },
      }),
    ).toEqual({
      userId: "user_1",
      workspaceId: "ws_1",
      permissionMode: "bypass",
      record: null,
      origin: "chat",
      workflowStep: null,
    });
  });

  test("other users have no workspace; services and anonymous callers are not Comp AI users", () => {
    expect(
      compCaller({
        authenticator: "local-dev",
        principalType: "user",
        principalId: "user_1",
        attributes: {},
      }),
    ).toEqual({
      userId: "user_1",
      workspaceId: null,
      permissionMode: "manual",
      record: null,
      origin: "chat",
      workflowStep: null,
    });
    expect(
      compCaller({
        authenticator: "comp-proxy",
        principalType: "service",
        principalId: "comp-api",
        attributes: {},
      }),
    ).toBeNull();
    expect(compCaller(null)).toBeNull();
  });

  test("a chat from a record sheet names its record; a malformed one is dropped", () => {
    expect(recordFrom("company", "com_0123456789abcdefghijklmn")).toEqual({
      kind: "company",
      id: "com_0123456789abcdefghijklmn",
    });
    expect(recordFrom("company", "ctc_0123456789abcdefghijklmn")).toBeNull();
    expect(recordFrom("invoice", "com_0123456789abcdefghijklmn")).toBeNull();
  });

  test("what runs the turn: a workflow session, a record's chat, or a chat", () => {
    const record = { recordKind: "contact", recordId: "ctc_0123456789abcdefghijklmn" };

    expect(originOf({ ...record, origin: "workflow" })).toBe("workflow");
    expect(originOf({ ...record, origin: "research" })).toBe("sheet");
    expect(originOf(record)).toBe("sheet");
    expect(originOf({})).toBe("chat");
  });

  test("only a workflow session carries its step, and only a valid one", () => {
    const step = { workflowRun: "wfr_1", workflowNode: "research" };

    expect(stepOf({ origin: "workflow", ...step })).toEqual({
      runId: "wfr_1",
      nodeKey: "research",
      itemIndex: null,
    });
    expect(stepOf({ origin: "workflow", ...step, workflowItem: "3" })?.itemIndex).toBe(3);
    expect(stepOf(step)).toBeNull();
    expect(
      stepOf({ origin: "workflow", workflowRun: "wfr 1", workflowNode: "research" }),
    ).toBeNull();
    expect(stepOf({ origin: "workflow", ...step, workflowItem: "-1" })).toBeNull();
  });
});
