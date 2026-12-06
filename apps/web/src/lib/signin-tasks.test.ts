import { describe, expect, test } from "bun:test";
import type { TaskItem } from "@comp/compliance/tasks";
import { onlySigninOf, signinIdOfRef } from "./signin-tasks.ts";

const item = (ref: string): TaskItem => ({
  ref,
  title: "Sign in to google.com again",
  closes_when: "Closes when someone signs in again.",
  assignee_user_id: null,
  due_at: null,
  priority: "high",
  opened_at: "2026-12-05T22:58:34.000Z",
  control_id: null,
  evidence_id: null,
  risk_id: null,
  person_id: null,
  vendor_id: null,
  policy_id: null,
});

/** A sign-in kind task with these items. */
const task = (refs: string[]) => ({
  producer: "hub:tasks",
  subject_ref: "kind:signin_lost",
  items: refs.map(item),
});

describe("sign-in tasks (ADR 0061)", () => {
  test("reads a sign-in item's ref", () => {
    expect(signinIdOfRef("browser_signin:bsn_1")).toBe("bsn_1");
    expect(signinIdOfRef("browser_signin:")).toBeNull();
    expect(signinIdOfRef("person:psn_1")).toBeNull();
    expect(signinIdOfRef(null)).toBeNull();
  });

  test("a sign-in task with one sign-in goes to its chat; one with several opens its sheet", () => {
    expect(onlySigninOf(task(["browser_signin:bsn_1"]))).toBe("bsn_1");
    expect(onlySigninOf(task(["browser_signin:bsn_1", "browser_signin:bsn_2"]))).toBeNull();
    expect(onlySigninOf({ producer: "member", subject_ref: null, items: [] })).toBeNull();
  });
});
