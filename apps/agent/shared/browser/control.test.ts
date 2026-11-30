import { expect, test } from "bun:test";
import { handsBackControl } from "./control.ts";

const owner = { userId: "usr_a", workspaceId: "wsp_a" };

test("a message from the person who took control hands the browser back", () => {
  expect(handsBackControl({ owner: "user" }, owner, owner, true)).toBe(true);
});

test("nothing changes when the agent already has control or nothing was sent", () => {
  expect(handsBackControl({ owner: "agent" }, owner, owner, true)).toBe(false);
  expect(handsBackControl({ owner: "user" }, owner, owner, false)).toBe(false);
  expect(handsBackControl(null, owner, owner, true)).toBe(false);
});

test("only the browser's owner, in its workspace, hands it back", () => {
  expect(handsBackControl({ owner: "user" }, owner, { ...owner, userId: "usr_b" }, true)).toBe(
    false,
  );
  expect(handsBackControl({ owner: "user" }, owner, { ...owner, workspaceId: null }, true)).toBe(
    false,
  );
  expect(handsBackControl({ owner: "user" }, null, owner, true)).toBe(false);
});
