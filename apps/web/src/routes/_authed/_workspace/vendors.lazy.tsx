import { createLazyFileRoute } from "@tanstack/react-router";
import { RecordsPage } from "../../../components/records/records-page.tsx";
import { VendorsTable } from "../../../components/vendors/vendors-table.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/vendors")({
  component: VendorsPage,
});

function VendorsPage() {
  return (
    <RecordsPage create="vendor" createLabel="New vendor" title="Vendors">
      {(workspaceId, userId) => <VendorsTable userId={userId} workspaceId={workspaceId} />}
    </RecordsPage>
  );
}
