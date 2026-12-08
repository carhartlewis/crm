import { type ChatKind, isChatKind } from "@comp/core/chat";
import { LOCALE } from "@comp/ui/patterns/ui-copy";
import type { Chat } from "./chats.ts";
import { taskSourceLabel } from "./compliance/labels.ts";
import type { Task } from "./compliance/rows.ts";
import { isKindTask, isMyOpenTask, listedTasks, taskItems } from "./compliance/tasks.ts";
import type { RecordKind } from "./records.ts";

/**
 * Overview (spec 4.3, ADR 0063): the viewer's open tasks by due day ("Coming up"), and their
 * chats by the day of their last message. Pure: every function takes `now` or plain rows, so
 * tests set the time.
 */

/** The days "Coming up" shows at a time; < and > move by this many. */
export const DAYS_PER_PAGE = 5;

/** Local midnight of the day `at` falls on, moved by `days`. */
export function startOfDay(at: number, days = 0) {
  const date = new Date(at);

  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** A task in "Coming up". */
export interface ComingTask {
  readonly id: string;
  readonly title: string;
  /** Due before today: it shows in today's row. */
  readonly overdue: boolean;
  /** The line under the title, such as "9:00 AM · Member" or "Overdue · Dec 3 · Policy". */
  readonly detail: string;
}

/** One day of "Coming up". */
export interface ComingDay {
  /** Local midnight of the day. */
  readonly day: number;
  readonly today: boolean;
  /** By due time; overdue tasks first. */
  readonly tasks: readonly ComingTask[];
}

const isEndOfDay = (date: Date) => date.getHours() === 23 && date.getMinutes() === 59;

/** A time of day, such as "9:00 AM". */
export const formatTime = (at: number) =>
  new Date(at).toLocaleTimeString(LOCALE, { hour: "numeric", minute: "2-digit" });

/** A day without its year, such as "Dec 3". */
export const formatShortDay = (at: number) =>
  new Date(at).toLocaleDateString(LOCALE, { month: "short", day: "numeric" });

/**
 * A heading in the chat list: "Today", "Yesterday", or the day with its weekday, such as
 * "Fri, Dec 4". A day of another year adds the year.
 */
export function formatDayHeading(day: number, now: number) {
  const today = startOfDay(now);

  if (day === today) return "Today";

  if (day === startOfDay(now, -1)) return "Yesterday";

  const sameYear = new Date(day).getFullYear() === new Date(today).getFullYear();

  return new Date(day).toLocaleDateString(LOCALE, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

/** A day's month, such as "December". */
export const formatMonth = (at: number) =>
  new Date(at).toLocaleDateString(LOCALE, { month: "long" });

/** A day's short weekday, such as "Tue". */
export const formatWeekday = (at: number) =>
  new Date(at).toLocaleDateString(LOCALE, { weekday: "short" });

/** A task of the viewer's with a due date: what "Coming up" needs, before it reads the clock. */
export interface DatedTask {
  readonly id: string;
  readonly title: string;
  readonly dueAt: number;
  /** Where the task comes from, such as "Policy". */
  readonly source: string;
  /** For a kind task, how many records it covers; else 0. */
  readonly records: number;
}

/**
 * The viewer's open tasks that have a due date. Only listed tasks count: a kind task is one task,
 * at the earliest due date of its records. It does not read the clock, so a caller can keep the
 * result while only the time changes.
 */
export function myDatedTasks(tasks: readonly Task[], userId: string): readonly DatedTask[] {
  const dated: DatedTask[] = [];

  for (const task of listedTasks(tasks)) {
    if (task.due_at === null || !isMyOpenTask(task, userId)) continue;

    const dueAt = Date.parse(task.due_at);

    if (Number.isNaN(dueAt)) continue;

    dated.push({
      id: task.id,
      title: task.title,
      dueAt,
      source: taskSourceLabel(task.producer, task.subject_ref),
      records: isKindTask(task) ? taskItems(task).length : 0,
    });
  }

  return dated;
}

/**
 * The line under a task's title: when it was due if overdue, else its due time unless it is the
 * end-of-day default (23:59, from "Today" and "Tomorrow"); then its source; then, for a kind
 * task, how many records it covers.
 */
function taskDetail(task: DatedTask, overdue: boolean) {
  const { dueAt, records } = task;

  return [
    overdue
      ? `Overdue · ${formatShortDay(dueAt)}`
      : isEndOfDay(new Date(dueAt))
        ? null
        : formatTime(dueAt),
    task.source,
    records > 0 ? `${records} ${records === 1 ? "record" : "records"}` : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/** A page of "Coming up". */
export interface ComingPage {
  readonly days: readonly ComingDay[];
  /** The page shown: the one asked for, kept between 0 and the last page. */
  readonly page: number;
  /** How many pages there are; at least 1, as today is always shown. */
  readonly pages: number;
}

/**
 * Page `page` of the days with tasks from `myDatedTasks`, by local due day, `DAYS_PER_PAGE` days
 * at a time. Days with no tasks are skipped, however far away the next task is. Today is always
 * the first day, and tasks due before today fold into it as overdue.
 */
export function comingUp(tasks: readonly DatedTask[], now: number, page: number): ComingPage {
  const today = startOfDay(now);
  const byDay = new Map<number, { dueAt: number; task: ComingTask }[]>([[today, []]]);

  for (const task of tasks) {
    const { dueAt } = task;
    const overdue = dueAt < today;
    const day = overdue ? today : startOfDay(dueAt);

    const entry = {
      dueAt,
      task: { id: task.id, title: task.title, overdue, detail: taskDetail(task, overdue) },
    };

    const list = byDay.get(day);

    if (list) list.push(entry);
    else byDay.set(day, [entry]);
  }

  const pages = Math.ceil(byDay.size / DAYS_PER_PAGE);
  const shown = Math.min(Math.max(0, page), pages - 1);
  const first = shown * DAYS_PER_PAGE;

  const days = [...byDay.entries()]
    .toSorted(([a], [b]) => a - b)
    .slice(first, first + DAYS_PER_PAGE)
    .map(([day, entries]) => ({
      day,
      today: day === today,
      tasks: entries
        .toSorted((a, b) => a.dueAt - b.dueAt || a.task.title.localeCompare(b.task.title))
        .map((entry) => entry.task),
    }));

  return { days, page: shown, pages };
}

/** One day of the chat list. */
export interface ChatDay {
  /** Local midnight of the day. */
  readonly day: number;
  /** Newest message first. */
  readonly chats: readonly Chat[];
}

/** Chats by the local day of their last message: newest day first, newest chat first in it. */
export function chatDays(chats: readonly Chat[]): readonly ChatDay[] {
  const days: { day: number; chats: Chat[] }[] = [];

  const newestFirst = chats
    .map((chat) => ({ chat, at: Date.parse(chat.last_message_at) }))
    .toSorted((a, b) => b.at - a.at);

  for (const { chat, at } of newestFirst) {
    const day = startOfDay(at);
    const last = days.at(-1);

    if (last?.day === day) last.chats.push(chat);
    else days.push({ day, chats: [chat] });
  }

  return days;
}

/** Each record kind's name, for a chat about a record. */
const RECORD_KIND_NAMES = {
  task: "Task",
  person: "Person",
  policy: "Policy",
  vendor: "Vendor",
  risk: "Risk",
  framework: "Framework",
  control: "Control",
  pentest: "Pentest",
  pentest_finding: "Pentest finding",
  device: "Device",
} satisfies Record<RecordKind, string>;

const isNamedKind = (kind: string): kind is keyof typeof RECORD_KIND_NAMES =>
  Object.hasOwn(RECORD_KIND_NAMES, kind);

/** Each chat kind's name, for a chat that did more than talk (ADR 0064). */
const CHAT_KIND_NAMES = {
  evidence: "Evidence",
  browser: "Browser",
  preview: "Preview",
  research: "Research",
} satisfies Record<Exclude<ChatKind, "chat">, string>;

/** Which icon a chat row shows: its chat kind, its record's kind, or the plain chat icon. */
export type ChatRowIcon = keyof typeof CHAT_KIND_NAMES | RecordKind | "chat";

/** A chat row's subtitle and icon. */
export interface ChatSubject {
  /** Under the title, such as "Browser · Vendor", "Vendor" or "Chat". */
  readonly label: string;
  readonly icon: ChatRowIcon;
}

/**
 * What a chat row shows under its title, and its icon (ADR 0064). A kind above `chat` wins and
 * names the chat's record after it, such as "Browser · Vendor". Else a chat about a record names
 * the record's kind, such as "Vendor". Else "Chat". A kind the app does not know reads as `chat`.
 */
export function chatSubject(chat: Pick<Chat, "kind" | "record_kind" | "record_id">): ChatSubject {
  const kind = isChatKind(chat.kind) && chat.kind !== "chat" ? chat.kind : null;
  const record = chat.record_kind && chat.record_id ? chat.record_kind : null;
  const recordKind = record && isNamedKind(record) ? record : null;

  if (kind) {
    const label = CHAT_KIND_NAMES[kind];

    return {
      label: recordKind ? `${label} · ${RECORD_KIND_NAMES[recordKind]}` : label,
      icon: kind,
    };
  }

  return recordKind
    ? { label: RECORD_KIND_NAMES[recordKind], icon: recordKind }
    : { label: "Chat", icon: "chat" };
}
