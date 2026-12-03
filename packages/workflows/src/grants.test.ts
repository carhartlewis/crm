import { describe, expect, test } from "bun:test";
import type { ToolGrant } from "./definition.ts";
import { grantFor, grantsCanWrite, runnerGrants } from "./grants.ts";

const grants: ToolGrant[] = [
  { kind: "comp", tool: "get_company" },
  { kind: "comp", tool: "update_company" },
  { kind: "app", connectionId: "con_read", access: "read" },
  { kind: "app", connectionId: "con_write", access: "write" },
];

const readOnly = (tool: string) => tool.startsWith("get_");

describe("grantFor", () => {
  test("a comp tool needs a grant with its name", () => {
    expect(grantFor(grants, { tool: "get_company", readOnly: true })).toBe("allowed");
    expect(grantFor(grants, { tool: "get_deal", readOnly: true })).toBe("not_granted");
  });

  test("an app tool needs its connection; read access allows only read-only tools", () => {
    expect(grantFor(grants, { tool: "search", connectionId: "con_read", readOnly: true })).toBe(
      "allowed",
    );
    expect(grantFor(grants, { tool: "send", connectionId: "con_read", readOnly: false })).toBe(
      "read_only_grant",
    );
    expect(grantFor(grants, { tool: "send", connectionId: "con_write", readOnly: false })).toBe(
      "allowed",
    );
    expect(grantFor(grants, { tool: "send", connectionId: "con_other", readOnly: true })).toBe(
      "not_granted",
    );
  });
});

test("runnerGrants marks writes from the tool annotations", () => {
  expect(runnerGrants(grants, readOnly)).toEqual([
    { kind: "comp", tool: "get_company", write: false },
    { kind: "comp", tool: "update_company", write: true },
    { kind: "app", connectionId: "con_read", access: "read" },
    { kind: "app", connectionId: "con_write", access: "write" },
  ]);
});

test("grantsCanWrite finds a write grant", () => {
  expect(grantsCanWrite(grants.slice(0, 1), readOnly)).toBe(false);
  expect(grantsCanWrite(grants, readOnly)).toBe(true);
  expect(
    grantsCanWrite(
      [grants[2]].flatMap((grant) => (grant ? [grant] : [])),
      readOnly,
    ),
  ).toBe(false);
});
