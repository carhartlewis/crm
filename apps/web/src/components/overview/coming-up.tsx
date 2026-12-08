import chevronLeft from "@carbon/icons/es/chevron--left/16.js";
import chevronRight from "@carbon/icons/es/chevron--right/16.js";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { SkeletonLine } from "@comp/ui/patterns/skeleton-lines";
import { useLiveQuery } from "@tanstack/react-db";
import { useId, useRef, useState } from "react";
import { tasksCollection } from "../../lib/compliance/tasks.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import {
  type ComingDay,
  type ComingTask,
  comingUp,
  formatMonth,
  formatShortDay,
  formatWeekday,
  myDatedTasks,
} from "../../lib/overview.ts";
import { useOpenRecord } from "../../lib/records.ts";

const EarlierIcon = carbonIcon(chevronLeft);
const LaterIcon = carbonIcon(chevronRight);

/**
 * "Coming up" on Overview (spec 4.3): today and the next days with the viewer's open tasks, a few
 * days at a time. A task opens its sheet over the page.
 */
export function ComingUp({ workspaceId, userId }: { workspaceId: string; userId: string }) {
  const headingId = useId();
  const now = useMinuteClock();
  const open = useOpenRecord();
  const [asked, setPage] = useState(0);
  const earlierRef = useRef<HTMLButtonElement>(null);
  const laterRef = useRef<HTMLButtonElement>(null);

  const { data = [], isLoading } = useLiveQuery((q) =>
    q.from({ task: tasksCollection(workspaceId) }),
  );

  // Two steps, so the compiler keeps the first while only the minute changes.
  const dated = myDatedTasks(data, userId);
  const { days, page, pages } = comingUp(dated, now, asked);
  const first = days[0]?.day ?? now;
  const last = days.at(-1)?.day ?? now;
  const range = `${formatShortDay(first)} to ${formatShortDay(last)}`;

  // A button turns disabled at the first or last page, and a disabled button loses focus.
  const showEarlier = () => {
    setPage(page - 1);

    if (page - 1 === 0) laterRef.current?.focus();
  };

  const showLater = () => {
    setPage(page + 1);

    if (page + 1 === pages - 1) earlierRef.current?.focus();
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="animate-enter flex items-center justify-between gap-3">
        <h1 id={headingId} className="text-xl font-medium tracking-tight">
          Coming up
        </h1>
        {pages > 1 && (
          <div className="flex items-center gap-1">
            <Button
              ref={earlierRef}
              variant="ghost"
              size="icon-sm"
              aria-label="Earlier days"
              disabled={page === 0}
              onClick={showEarlier}
            >
              <EarlierIcon />
            </Button>
            <Button
              ref={laterRef}
              variant="ghost"
              size="icon-sm"
              aria-label="Later days"
              disabled={page === pages - 1}
              onClick={showLater}
            >
              <LaterIcon />
            </Button>
          </div>
        )}
      </div>
      {/* Says which days the card shows after < or >. */}
      <p className="sr-only" aria-live="polite">
        {range}
      </p>
      <div className="animate-enter enter-delay-1">
        {isLoading ? (
          // As tall as today's row, so the card does not jump when the tasks arrive.
          <div className="rounded-xl border bg-card px-5 py-5">
            <SkeletonLine size="2xl" width="two-thirds" />
          </div>
        ) : (
          <ul className="divide-y divide-dashed rounded-xl border bg-card">
            {days.map((day) => (
              <DayRow key={day.day} day={day} onOpen={(id) => open("task", id)} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** A day's item: its title over a quiet line, after a thin bar in the item's colour. */
const ITEM_CLASS =
  "relative flex min-w-0 flex-col rounded-md py-1.5 pr-2 pl-5 before:absolute before:inset-y-2 before:left-2 before:w-1 before:rounded-full";

function DayRow({ day, onOpen }: { day: ComingDay; onOpen: (id: string) => void }) {
  return (
    <li className="flex gap-4 px-4 py-4 sm:gap-6 sm:px-5">
      <div className="flex w-28 shrink-0 items-start gap-2.5 sm:w-40">
        {/* Two digits wide, so the month lines up on every day, 7 or 31. */}
        <span className="w-8 shrink-0 text-2xl leading-none tabular-nums">
          {new Date(day.day).getDate()}
        </span>
        <div className="flex min-w-0 flex-col text-sm">
          <span className="flex items-center gap-1.5">
            {formatMonth(day.day)}
            {day.today && (
              <>
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-chart-2" />
                <span className="sr-only">, today</span>
              </>
            )}
          </span>
          <span className="text-xs text-muted-foreground">{formatWeekday(day.day)}</span>
        </div>
      </div>
      {day.tasks.length === 0 ? (
        <p className={`${ITEM_CLASS} flex-1 text-sm text-muted-foreground before:bg-border`}>
          No tasks due today
        </p>
      ) : (
        <ul className="flex min-w-0 flex-1 flex-col gap-1">
          {day.tasks.map((task) => (
            <li key={task.id}>
              <TaskRow task={task} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function TaskRow({ task, onOpen }: { task: ComingTask; onOpen: (id: string) => void }) {
  return (
    <button
      type="button"
      data-overdue={task.overdue || undefined}
      onClick={() => onOpen(task.id)}
      className={`${ITEM_CLASS} w-full text-left transition-colors before:bg-chart-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring data-overdue:before:bg-destructive`}
    >
      <span className="truncate text-sm">{task.title}</span>
      <span className="truncate text-xs text-muted-foreground">{task.detail}</span>
    </button>
  );
}
