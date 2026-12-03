import { createLazyFileRoute } from "@tanstack/react-router";
import { RecordsPage } from "../../../components/records/records-page.tsx";
import { RisksTable } from "../../../components/risks/risks-table.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/risks")({
  component: RisksPage,
});

function RisksPage() {
  return (
    <RecordsPage create="risk" createLabel="New risk" title="Risks">
      {(workspaceId, userId) => <RisksTable userId={userId} workspaceId={workspaceId} />}
    </RecordsPage>
  );
}
