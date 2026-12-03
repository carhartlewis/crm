import { createLazyFileRoute } from "@tanstack/react-router";
import { RecordsPage } from "../../../components/records/records-page.tsx";
import { TasksTable } from "../../../components/tasks/tasks-table.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/tasks")({
  component: TasksPage,
});

function TasksPage() {
  return (
    <RecordsPage create="task" createLabel="New task" title="Tasks">
      {(workspaceId, userId) => <TasksTable userId={userId} workspaceId={workspaceId} />}
    </RecordsPage>
  );
}
