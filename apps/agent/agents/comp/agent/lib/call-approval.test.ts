import { describe, expect, test } from "bun:test";
import { decideCall, PLAN_REASON } from "./call-approval.ts";

function decide(
  toolName: string,
  hints: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean },
  permissionMode = "",
) {
  return decideCall(
    "connections",
    {
      authenticator: "comp-proxy",
      principalType: "user",
      principalId: "u1",
      attributes: permissionMode
        ? { workspaceId: "ws_1", permissionMode }
        : { workspaceId: "ws_1" },
    },
    `connections__${toolName}`,
    hints,
  );
}

const create = { readOnlyHint: false, destructiveHint: false };
const forget = { readOnlyHint: false, destructiveHint: true };
const send = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

describe("call approval", () => {
  test("Manual asks before changes; reads run", () => {
    expect(decide("comp__list_companies", { readOnlyHint: true })).toBe("not-applicable");
    expect(decide("comp__create_company", create)).toBe("user-approval");
  });

  test("Auto runs changes and asks before risky calls", () => {
    expect(decide("comp__create_company", create, "auto")).toBe("not-applicable");
    expect(decide("comp__forget", forget, "auto")).toBe("user-approval");
  });

  test("Bypass runs risky calls, marked", () => {
    expect(decide("superhuman__send_email", {}, "bypass")).toEqual({
      type: "approved",
      reason: "risky",
    });
  });

  test("a send that leaves Comp AI asks in Manual and Auto, runs marked in Bypass, and Plan refuses it", () => {
    expect(decide("notes__share_note", send)).toBe("user-approval");
    expect(decide("notes__share_note", send, "auto")).toBe("user-approval");
    expect(decide("notes__share_note", send, "bypass")).toEqual({
      type: "approved",
      reason: "risky",
    });
    expect(decide("notes__share_note", send, "plan")).toEqual({
      type: "denied",
      reason: PLAN_REASON,
    });
  });

  test("Plan runs reads and refuses every change with a reason the model acts on", () => {
    expect(decide("comp__list_companies", { readOnlyHint: true }, "plan")).toBe("not-applicable");
    expect(decide("comp__create_company", create, "plan")).toEqual({
      type: "denied",
      reason: PLAN_REASON,
    });
    expect(decide("comp__forget", forget, "plan")).toMatchObject({ type: "denied" });
  });

  test("an unknown mode is Manual, and a caller who isn't a Comp AI user is refused", () => {
    expect(decide("comp__create_company", create, "yolo")).toBe("user-approval");
    expect(decideCall("connections", null, "connections__comp__list_companies", {})).toMatchObject({
      type: "denied",
    });
  });
});
