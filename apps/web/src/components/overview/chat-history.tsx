import applicationWeb from "@carbon/icons/es/application--web/16.js";
import certificate from "@carbon/icons/es/certificate/16.js";
import chat from "@carbon/icons/es/chat/16.js";
import checkboxChecked from "@carbon/icons/es/checkbox--checked/16.js";
import debug from "@carbon/icons/es/debug/16.js";
import documentTasks from "@carbon/icons/es/document--tasks/16.js";
import laptop from "@carbon/icons/es/laptop/16.js";
import search from "@carbon/icons/es/search/16.js";
import security from "@carbon/icons/es/security/16.js";
import view from "@carbon/icons/es/view/16.js";
import { Checkbox } from "@comp/ui/components/checkbox";
import { carbonIcon } from "@comp/ui/components/icon";
import type { TableSelection } from "@comp/ui/patterns/data-table/use-table-selection";
import { UI_COPY } from "@comp/ui/patterns/ui-copy";
import { Link } from "@tanstack/react-router";
import { cn } from "@comp/ui/lib/utils";
import { type ComponentType, type ReactNode, useId } from "react";
import type { Chat } from "../../lib/chats.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import {
  type ChatRowIcon,
  chatDays,
  chatSubject,
  formatDayHeading,
  formatTime,
} from "../../lib/overview.ts";
import { pageById } from "../../lib/pages.ts";
import { ChatMenu, type ChatMenuRequest, MenuIcon } from "../chat/chat-menu.tsx";
import { ShareChip } from "../chat/share-menu.tsx";
import type { ChatsApi } from "../chat/use-chats.ts";

/**
 * Each chat row's icon (ADR 0064): one per chat kind, and for a chat about a record its kind's
 * icon, as its tab or its chip in a chat shows it.
 */
const ROW_ICONS = {
  evidence: carbonIcon(documentTasks),
  browser: carbonIcon(applicationWeb),
  preview: carbonIcon(view),
  research: carbonIcon(search),
  chat: carbonIcon(chat),
  task: pageById("tasks").icon,
  person: pageById("people").icon,
  policy: pageById("policies").icon,
  vendor: pageById("vendors").icon,
  risk: pageById("risks").icon,
  framework: carbonIcon(certificate),
  control: carbonIcon(checkboxChecked),
  pentest: carbonIcon(security),
  pentest_finding: carbonIcon(debug),
  device: carbonIcon(laptop),
} satisfies { readonly [K in ChatRowIcon]: ComponentType };

export interface ChatHistoryProps {
  readonly chats: readonly Chat[];
  readonly loading: boolean;
  readonly api: ChatsApi;
  readonly userId: string;
  readonly workspaceId: string;
  /** The rows ticked for the selection bar (Overview owns it). */
  readonly selection: TableSelection;
  /** A row's `…` menu asks for a dialog. */
  readonly onRequest: (request: ChatMenuRequest) => void;
}

/**
 * The chats the viewer can see on Overview (spec 4.3), by the day of their last message, newest
 * first. Each row opens its chat; hover shows its checkbox for the selection, its visibility
 * chip (Private or Shared, ADR 0066) and its `…` menu.
 */
export function ChatHistory({
  chats,
  loading,
  api,
  userId,
  workspaceId,
  selection,
  onRequest,
}: ChatHistoryProps) {
  const headingId = useId();
  const now = useMinuteClock();
  const days = chatDays(chats);
  const selecting = selection.count > 0;

  return (
    <section
      aria-labelledby={headingId}
      className="animate-enter enter-delay-2 flex flex-col gap-4"
    >
      <h2 id={headingId} className="text-sm font-medium text-muted-foreground">
        Chats
      </h2>
      {loading ? null : days.length === 0 ? (
        <p className="text-sm text-muted-foreground">Your chats show here.</p>
      ) : (
        days.map((day) => (
          <div key={day.day} className="flex flex-col gap-1">
            <h3 className="text-xs text-muted-foreground">{formatDayHeading(day.day, now)}</h3>
            {/* The rows' padding hangs out to the left, so their icons line up with the headings. */}
            <ul className="-mx-2 flex flex-col">
              {day.chats.map((item) => (
                <ChatRow
                  key={item.id}
                  chat={item}
                  selected={selection.has(item.id)}
                  selecting={selecting}
                  onSelectedChange={(selected) => selection.toggle(item.id, selected)}
                >
                  {/* Only the starter shares a chat (ADR 0066). */}
                  {item.created_by_id === userId && (
                    <ShareChip chat={item} workspaceId={workspaceId} />
                  )}
                  <ChatMenu
                    chat={item}
                    api={api}
                    userId={userId}
                    workspaceId={workspaceId}
                    onRequest={onRequest}
                    trigger={
                      <button
                        type="button"
                        aria-label={`${item.title} options`}
                        className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-background aria-expanded:text-foreground"
                      >
                        <MenuIcon />
                      </button>
                    }
                  />
                </ChatRow>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

export interface ChatRowProps {
  readonly chat: Chat;
  readonly selected: boolean;
  /** Some row is selected: every checkbox stays shown. */
  readonly selecting: boolean;
  readonly onSelectedChange: (selected: boolean) => void;
  /** The hover actions at the row's end: its sharing control and `…` menu. */
  readonly children?: ReactNode;
}

/**
 * One chat: a link to it, with its checkbox in the gutter to the left and its actions over its
 * time on hover or keyboard focus. The checkbox and actions sit beside the link, never inside it.
 * A click leaves no highlight: only a selected row stays muted. On narrow
 * screens, with no hover, the actions stay shown after the time and the checkbox is left out.
 */
export function ChatRow({
  chat: item,
  selected,
  selecting,
  onSelectedChange,
  children,
}: ChatRowProps) {
  const subject = chatSubject(item);
  const Icon = ROW_ICONS[subject.icon];

  return (
    <li
      data-selected={selected || undefined}
      className="group/chat-row relative flex min-w-0 items-center rounded-lg transition-colors hover:bg-muted has-focus-visible:bg-muted has-aria-expanded:bg-muted data-selected:bg-muted"
    >
      <span
        className={cn(
          "absolute right-full mr-2 flex items-center transition-opacity max-sm:hidden",
          selecting
            ? "opacity-100"
            : "opacity-0 group-hover/chat-row:opacity-100 group-has-focus-visible/chat-row:opacity-100",
        )}
      >
        <Checkbox
          checked={selected}
          onCheckedChange={(checked) => onSelectedChange(checked)}
          aria-label={UI_COPY.selectNamedRow(item.title)}
        />
      </span>
      <Link
        to="/chats/$chatId"
        params={{ chatId: item.id }}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
          <Icon />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm">{item.title}</span>
          <span className="truncate text-xs text-muted-foreground">{subject.label}</span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatTime(Date.parse(item.last_message_at))}
        </span>
      </Link>
      {children ? (
        <div className="flex shrink-0 items-center gap-1 pr-2 md:absolute md:inset-y-0 md:right-0 md:rounded-r-lg md:bg-muted md:pl-2 md:opacity-0 md:transition-opacity md:group-hover/chat-row:opacity-100 md:group-has-focus-visible/chat-row:opacity-100 md:has-aria-expanded:opacity-100">
          {children}
        </div>
      ) : null}
    </li>
  );
}
