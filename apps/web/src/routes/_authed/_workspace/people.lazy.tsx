import { Tabs, TabsList, TabsTrigger } from "@comp/ui/components/tabs";
import { createLazyFileRoute } from "@tanstack/react-router";
import { useQueryState } from "nuqs";
import { DevicesTable } from "../../../components/devices/devices-table.tsx";
import { EnrolDeviceButton } from "../../../components/devices/enrol-device-button.tsx";
import { PeopleTable } from "../../../components/people/people-table.tsx";
import { RecordsPage } from "../../../components/records/records-page.tsx";
import { type PeopleView, peopleViewParser } from "../../../lib/people-views.ts";

export const Route = createLazyFileRoute("/_authed/_workspace/people")({
  component: PeoplePage,
});

/** The Devices view's action in place of New person. */
function deviceActions(workspaceId: string, userId: string) {
  return <EnrolDeviceButton userId={userId} workspaceId={workspaceId} />;
}

/**
 * People, and its Devices view (`?view=devices`, spec 9.6): the sidebar keeps its seven tabs, so
 * devices live beside the people who enrol them.
 */
function PeoplePage() {
  const [view, setView] = useQueryState("view", peopleViewParser);

  return (
    <RecordsPage
      actions={view === "devices" ? deviceActions : undefined}
      create="person"
      createLabel="New person"
      title="People"
      views={
        <Tabs onValueChange={(next: PeopleView) => void setView(next)} value={view}>
          <TabsList aria-label="View">
            <TabsTrigger value="people">People</TabsTrigger>
            <TabsTrigger value="devices">Devices</TabsTrigger>
          </TabsList>
        </Tabs>
      }
    >
      {(workspaceId, userId) =>
        view === "devices" ? (
          <DevicesTable key="devices" userId={userId} workspaceId={workspaceId} />
        ) : (
          <PeopleTable key="people" userId={userId} workspaceId={workspaceId} />
        )
      }
    </RecordsPage>
  );
}
