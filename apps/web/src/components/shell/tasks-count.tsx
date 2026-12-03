import { useLiveQuery } from "@tanstack/react-db";
import { myOpenTasks, tasksCollection } from "../../lib/compliance/tasks.ts";

/**
 * The number of open tasks assigned to the viewer, on the Tasks tab. Nothing shows at zero, or
 * while the row's hotkey shows on hover.
 */
export default function TasksCount({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const { data = [] } = useLiveQuery((q) => q.from({ task: tasksCollection(workspaceId) }));
  const count = myOpenTasks(data, userId);

  if (count === 0) return null;

  return (
    <span
      aria-label={`${count} open ${count === 1 ? "task" : "tasks"} for you`}
      className="ml-auto text-muted-foreground tabular-nums group-hover/menu-item:hidden group-has-focus-visible/menu-item:hidden group-data-[collapsible=icon]:hidden"
    >
      {count}
    </span>
  );
}
