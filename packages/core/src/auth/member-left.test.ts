import { expect, test } from "bun:test";
import { memberLeft } from "./server.ts";

/** The slice of better-auth's hook context the after hook reads. */
type HookContext = Parameters<ReturnType<typeof memberLeft>>[0];

/** What `/organization/leave` answers: the member who left, or the refusal. */
type LeaveAnswer =
  | { readonly organizationId: string; readonly userId: string; readonly role?: string }
  | Error;

const context = (path: string, returned: LeaveAnswer): HookContext =>
  // SAFETY: the hook reads only `path` and `context.returned`, which this object has.
  ({ path, context: { returned } }) as HookContext;

test("a member who leaves a workspace is reported like a removed one", async () => {
  const left: [string, string][] = [];
  const hook = memberLeft((workspaceId, userId) => left.push([workspaceId, userId]));

  await hook(
    context("/organization/leave", { organizationId: "ws_1", userId: "u1", role: "member" }),
  );
  // A refused leave answers with an error; another route says nothing about membership.
  await hook(context("/organization/leave", new Error("You cannot leave as the only owner")));
  await hook(context("/sign-out", { organizationId: "ws_2", userId: "u2" }));

  expect(left).toEqual([["ws_1", "u1"]]);
});
