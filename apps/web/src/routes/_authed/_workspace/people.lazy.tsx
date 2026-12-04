import { createLazyFileRoute } from "@tanstack/react-router";
import { PeopleTable } from "../../../components/people/people-table.tsx";
import { RecordsPage } from "../../../components/records/records-page.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/people")({
  component: PeoplePage,
});

/**
 * People. A person's devices are on their sheet's Devices tab (spec 9.6), the one list of them;
 * a device opens its sheet over the person's.
 */
function PeoplePage() {
  return (
    <RecordsPage create="person" createLabel="New person" title="People">
      {(workspaceId, userId) => <PeopleTable userId={userId} workspaceId={workspaceId} />}
    </RecordsPage>
  );
}
