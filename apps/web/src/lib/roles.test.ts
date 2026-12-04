import { expect, test } from "bun:test";
import { isManager } from "./roles.ts";

test("owners and admins are managers, also in a combined role", () => {
  expect(isManager("owner")).toBe(true);
  expect(isManager("member,admin")).toBe(true);
  expect(isManager("member, admin")).toBe(true);
  expect(isManager("member")).toBe(false);
  expect(isManager(null)).toBe(false);
  expect(isManager(undefined)).toBe(false);
});
