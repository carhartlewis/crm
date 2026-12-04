import dashboard from "@carbon/icons/es/dashboard/16.js";
import flow from "@carbon/icons/es/flow/16.js";
import partnership from "@carbon/icons/es/partnership/16.js";
import policy from "@carbon/icons/es/policy/16.js";
import task from "@carbon/icons/es/task/16.js";
import userMultiple from "@carbon/icons/es/user--multiple/16.js";
import warningHex from "@carbon/icons/es/warning--hex/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import { type Shortcut, shortcuts, tabShortcut } from "./shortcuts.ts";

/**
 * The sidebar's seven tabs (spec 4.2). Tabs are fixed: they do not move, collapse or unpin, and
 * they are not in the pinned order. Overview is ⌥0; the six after it are ⌥1 to ⌥6.
 */
export const pages = [
  {
    id: "overview",
    label: "Overview",
    to: "/",
    icon: carbonIcon(dashboard),
    description: "Your frameworks and their scores, and a chat with Comp AI.",
    shortcut: shortcuts.overview,
  },
  {
    id: "tasks",
    label: "Tasks",
    to: "/tasks",
    icon: carbonIcon(task),
    description: "Work that keeps your controls passing, from your team and from Comp AI.",
    shortcut: tabShortcut(0),
  },
  {
    id: "people",
    label: "People",
    to: "/people",
    icon: carbonIcon(userMultiple),
    description: "Everyone who works for you, and the checks each of them needs.",
    shortcut: tabShortcut(1),
  },
  {
    id: "policies",
    label: "Policies",
    to: "/policies",
    icon: carbonIcon(policy),
    description: "Your policies, their reviews and who has signed them.",
    shortcut: tabShortcut(2),
  },
  {
    id: "vendors",
    label: "Vendors",
    to: "/vendors",
    icon: carbonIcon(partnership),
    description: "The services you rely on, their reports and their reviews.",
    shortcut: tabShortcut(3),
  },
  {
    id: "risks",
    label: "Risks",
    to: "/risks",
    icon: carbonIcon(warningHex),
    description: "Your risk register: what could go wrong and how you treat it.",
    shortcut: tabShortcut(4),
  },
  {
    id: "workflows",
    label: "Workflows",
    to: "/workflows",
    icon: carbonIcon(flow),
    description: "Automations that run when something in your workspace changes.",
    shortcut: tabShortcut(5),
  },
] as const satisfies readonly {
  id: string;
  label: string;
  to: string;
  icon: unknown;
  description: string;
  shortcut: Shortcut;
}[];

export type Page = (typeof pages)[number];

/**
 * The Ask Comp AI button above the tabs: a new chat, on Overview's composer. It shares Overview's
 * ⌥0 (`shortcuts.newChat`), which the tabs bind.
 */
export const askCompAi = {
  label: "Ask Comp AI",
  to: "/",
  shortcut: shortcuts.newChat,
} as const satisfies { label: string; to: string; shortcut: Shortcut };

export type PageId = Page["id"];

/** How many tabs follow Overview; pinned chats take the ⌥ numbers after them. */
export const TABS_AFTER_OVERVIEW = pages.length - 1;

const byId = new Map<string, Page>(pages.map((page) => [page.id, page]));

export function pageById(id: PageId): Page {
  // Every PageId is a key of `byId` by construction.
  return byId.get(id) ?? pages[0];
}

/** The tab a pathname belongs to (its own route or anything below it). Overview is `/` only. */
export function pageForPath(pathname: string): Page | undefined {
  return pages.find((page) =>
    page.to === "/" ? pathname === "/" : pathname === page.to || pathname.startsWith(`${page.to}/`),
  );
}

export function isPageId(value: unknown): value is PageId {
  return byId.has(String(value));
}
