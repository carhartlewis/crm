import { createLazyFileRoute } from "@tanstack/react-router";
import { RecordsPage } from "../../../components/records/records-page.tsx";
import { PeopleTable } from "../../../components/people/people-table.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/people")({
  component: PeoplePage,
});

function PeoplePage() {
  return (
    <RecordsPage create="person" createLabel="New person" title="People">
      {(workspaceId, userId) => <PeopleTable userId={userId} workspaceId={workspaceId} />}
    </RecordsPage>
  );
}
