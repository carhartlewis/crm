import { createLazyFileRoute } from "@tanstack/react-router";
import { RecordsPage } from "../../../components/records/records-page.tsx";
import { PoliciesTable } from "../../../components/policies/policies-table.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/policies")({
  component: PoliciesPage,
});

function PoliciesPage() {
  return (
    <RecordsPage create="policy" createLabel="New policy" title="Policies">
      {(workspaceId, userId) => <PoliciesTable userId={userId} workspaceId={workspaceId} />}
    </RecordsPage>
  );
}
