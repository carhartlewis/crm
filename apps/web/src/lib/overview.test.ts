import { describe, expect, test } from "bun:test";
import type { Chat } from "./chats.ts";
import type { Task } from "./compliance/rows.ts";
import { newTask } from "./compliance/tasks.ts";
import {
  type ChatSubject,
  chatDays,
  chatSubject,
  comingUp,
  formatDayHeading,
  formatShortDay,
  formatTime,
  myDatedTasks,
  startOfDay,
} from "./overview.ts";

// Local times, so the tests pass in any time zone. Monday 7 December 2026, 10:00.
const at = (month: number, day: number, hours = 12, minutes = 0) =>
  new Date(2026, month, day, hours, minutes).getTime();

const now = at(11, 7, 10);
const iso = (time: number) => new Date(time).toISOString();

const task = (id: string, due: number | null, changes: Partial<Task> = {}): Task => ({
  ...newTask("ws", "me", {
    title: id,
    description: null,
    assignee_user_id: "me",
    due_at: due === null ? null : iso(due),
  }),
  id,
  ...changes,
});

const item = (ref: string, assignee: string, due: number) => ({
  ref,
  title: `Item ${ref}`,
  closes_when: "Closes when done.",
  assignee_user_id: assignee,
  due_at: iso(due),
  priority: "normal",
  opened_at: "2026-12-01T00:00:00.000Z",
  control_id: null,
  evidence_id: null,
  risk_id: null,
  person_id: null,
  vendor_id: null,
  policy_id: null,
});

// The page's two steps in one: the viewer's dated tasks, then the days of page `page` at `time`.
const coming = (tasks: readonly Task[], userId: string, time: number, page: number) =>
  comingUp(myDatedTasks(tasks, userId), time, page).days;

const ids = (days: ReturnType<typeof coming>) =>
  days.map((day) => [new Date(day.day).getDate(), day.tasks.map((entry) => entry.id)]);

describe("coming up", () => {
  test("shows today with nothing due, and no other empty day", () => {
    expect(coming([], "me", now, 0)).toEqual([{ day: startOfDay(now), today: true, tasks: [] }]);
  });

  test("puts the viewer's open tasks on their local due day, by due time", () => {
    const tasks = [
      task("late", at(11, 8, 16)),
      task("early", at(11, 8, 9)),
      task("thursday", at(11, 10, 23, 59)),
      task("today", at(11, 7, 23, 59)),
    ];

    expect(ids(coming(tasks, "me", now, 0))).toEqual([
      [7, ["today"]],
      [8, ["early", "late"]],
      [10, ["thursday"]],
    ]);
  });

  test("leaves out tasks that are not the viewer's open, dated, listed tasks", () => {
    const tasks = [
      task("mine", at(11, 8)),
      task("theirs", at(11, 8), { assignee_user_id: "them" }),
      task("done", at(11, 8), { status: "done" }),
      task("archived", at(11, 8), { archived_at: "2026-12-06T00:00:00Z" }),
      task("undated", null),
      // A per-record hub task from before ADR 0059 is never listed.
      task("per-record", at(11, 8), { producer: "hub:tasks", subject_ref: "signal:policy:pol_1" }),
    ];

    expect(ids(coming(tasks, "me", now, 0))).toEqual([
      [7, []],
      [8, ["mine"]],
    ]);
  });

  test("shows a kind task once, at its due date, with how many records it covers", () => {
    const policies = task("Publish and approve policies", at(11, 9, 23, 59), {
      producer: "hub:tasks",
      subject_ref: "kind:fail_signal:policy",
      assignee_user_id: "them",
      items: [
        item("signal:policy:pol_1", "me", at(11, 9, 23, 59)),
        item("signal:policy:pol_2", "them", at(11, 12)),
        item("signal:policy:pol_3", "them", at(11, 12)),
      ],
    });

    expect(coming([policies], "me", now, 0)[1]?.tasks).toEqual([
      {
        id: "Publish and approve policies",
        title: "Publish and approve policies",
        overdue: false,
        detail: "Policy · 3 records",
      },
    ]);
  });

  test("names the due time unless it is the end-of-day default", () => {
    const [today] = coming(
      [task("timed", at(11, 7, 15, 30)), task("end of day", at(11, 7, 23, 59))],
      "me",
      now,
      0,
    );

    expect(today?.tasks.map((entry) => entry.detail)).toEqual([
      `${formatTime(at(11, 7, 15, 30))} · Member`,
      "Member",
    ]);
  });

  test("folds overdue tasks into today, first", () => {
    const tasks = [
      task("due today", at(11, 7, 9)),
      task("overdue", at(11, 3, 23, 59)),
      task("this morning", at(11, 7, 8)),
    ];

    const [today] = coming(tasks, "me", now, 0);

    expect(today?.tasks).toEqual([
      {
        id: "overdue",
        title: "overdue",
        overdue: true,
        detail: `Overdue · ${formatShortDay(at(11, 3))} · Member`,
      },
      expect.objectContaining({ id: "this morning", overdue: false }),
      expect.objectContaining({ id: "due today", overdue: false }),
    ]);
  });

  test("skips days without tasks, however far away the next task is", () => {
    const tasks = [task("new year's eve", at(11, 31, 23, 59)), task("next year", at(12, 15))];

    expect(ids(coming(tasks, "me", now, 0))).toEqual([
      [7, []],
      [31, ["new year's eve"]],
      [15, ["next year"]],
    ]);
  });

  test("shows five days at a time, today first, and keeps the page between the first and last", () => {
    const tasks = [9, 10, 14, 21, 22, 28, 30].map((day) => task(`dec ${day}`, at(11, day)));
    const dated = myDatedTasks(tasks, "me");

    expect(comingUp(dated, now, 0)).toMatchObject({ page: 0, pages: 2 });
    expect(ids(coming(tasks, "me", now, 0))).toEqual([
      [7, []],
      [9, ["dec 9"]],
      [10, ["dec 10"]],
      [14, ["dec 14"]],
      [21, ["dec 21"]],
    ]);
    expect(ids(coming(tasks, "me", now, 1))).toEqual([
      [22, ["dec 22"]],
      [28, ["dec 28"]],
      [30, ["dec 30"]],
    ]);
    expect(comingUp(dated, now, 5)).toEqual(comingUp(dated, now, 1));
    expect(comingUp(dated, now, -1)).toEqual(comingUp(dated, now, 0));
    expect(comingUp([], now, 3)).toMatchObject({ page: 0, pages: 1 });
  });

  test("starts today at local midnight", () => {
    const [today] = coming(
      [task("just after midnight", at(11, 7, 0, 1))],
      "me",
      at(11, 7, 23, 30),
      0,
    );

    expect(today?.tasks[0]).toMatchObject({ id: "just after midnight", overdue: false });
  });
});

const chat = (id: string, lastMessageAt: number, changes: Partial<Chat> = {}): Chat => ({
  id,
  workspace_id: "ws",
  created_by_id: "me",
  title: id,
  created_at: iso(lastMessageAt),
  updated_at: iso(lastMessageAt),
  last_message_at: iso(lastMessageAt),
  permission_mode: "manual",
  ...changes,
});

describe("chat days", () => {
  test("groups chats by the local day of their last message, newest first", () => {
    const chats = [
      chat("friday noon", at(11, 4, 12, 15)),
      chat("monday", at(11, 7, 9)),
      chat("friday morning", at(11, 4, 8)),
      chat("friday late", at(11, 4, 23, 59)),
      chat("saturday just after midnight", at(11, 5, 0, 1)),
    ];

    expect(
      chatDays(chats).map((day) => [
        new Date(day.day).getDate(),
        day.chats.map((entry) => entry.id),
      ]),
    ).toEqual([
      [7, ["monday"]],
      [5, ["saturday just after midnight"]],
      [4, ["friday late", "friday noon", "friday morning"]],
    ]);
  });

  test("shows nothing without chats", () => {
    expect(chatDays([])).toEqual([]);
  });

  test("a chat about a record names its kind", () => {
    expect(chatSubject({ record_kind: "vendor", record_id: "ven_1" })).toEqual({
      label: "Vendor",
      icon: "vendor",
    });
    expect(chatSubject({ record_kind: "pentest_finding", record_id: "ptf_1" }).label).toBe(
      "Pentest finding",
    );
    expect(chatSubject({ kind: "chat", record_kind: "risk", record_id: "rsk_1" })).toEqual({
      label: "Risk",
      icon: "risk",
    });
  });

  test("a chat with no record and no kind above chat is a Chat", () => {
    const plain = { label: "Chat", icon: "chat" } satisfies ChatSubject;

    expect(chatSubject({ record_kind: null, record_id: null })).toEqual(plain);
    expect(chatSubject({})).toEqual(plain);
    expect(chatSubject({ kind: "chat" })).toEqual(plain);
    expect(chatSubject({ kind: null })).toEqual(plain);
    expect(chatSubject({ record_kind: "company", record_id: "cmp_1" })).toEqual(plain);
    expect(chatSubject({ record_kind: "vendor", record_id: null })).toEqual(plain);
  });

  test("a chat's kind names it and picks its icon", () => {
    expect(chatSubject({ kind: "evidence" })).toEqual({ label: "Evidence", icon: "evidence" });
    expect(chatSubject({ kind: "browser" })).toEqual({ label: "Browser", icon: "browser" });
    expect(chatSubject({ kind: "preview" })).toEqual({ label: "Preview", icon: "preview" });
    expect(chatSubject({ kind: "research" })).toEqual({ label: "Research", icon: "research" });
  });

  test("a kind above chat wins over the record, and names the record after it", () => {
    expect(chatSubject({ kind: "browser", record_kind: "vendor", record_id: "ven_1" })).toEqual({
      label: "Browser · Vendor",
      icon: "browser",
    });
    expect(chatSubject({ kind: "research", record_kind: "company", record_id: "cmp_1" })).toEqual({
      label: "Research",
      icon: "research",
    });
  });

  test("a kind the app does not know reads as chat", () => {
    expect(chatSubject({ kind: "summary" })).toEqual({ label: "Chat", icon: "chat" });
    expect(chatSubject({ kind: "summary", record_kind: "policy", record_id: "pol_1" })).toEqual({
      label: "Policy",
      icon: "policy",
    });
  });

  test("a day heading says Today, Yesterday, or the day, with the year only for another year", () => {
    expect(formatDayHeading(startOfDay(now), now)).toBe("Today");
    expect(formatDayHeading(startOfDay(now, -1), now)).toBe("Yesterday");
    expect(formatDayHeading(startOfDay(at(11, 4)), now)).toBe(
      new Date(at(11, 4)).toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
      }),
    );
    expect(formatDayHeading(startOfDay(new Date(2025, 11, 30).getTime()), now)).toContain("2025");
  });
});
