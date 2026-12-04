import { Tabs, TabsList, TabsTrigger } from "@comp/ui/components/tabs";
import { createLazyFileRoute } from "@tanstack/react-router";
import { useQueryState } from "nuqs";
import { StartPentestButton } from "../../../components/pentests/start-pentest-button.tsx";
import { PentestsTable } from "../../../components/pentests/pentests-table.tsx";
import { RecordsPage } from "../../../components/records/records-page.tsx";
import { RisksTable } from "../../../components/risks/risks-table.tsx";
import { type RiskView, riskViewParser } from "../../../lib/risk-views.ts";

export const Route = createLazyFileRoute("/_authed/_workspace/risks")({
  component: RisksPage,
});

/** The Pentests view's action in place of New risk. */
function pentestActions(workspaceId: string, userId: string) {
  return <StartPentestButton userId={userId} workspaceId={workspaceId} />;
}

/**
 * Risks, and its Pentests view (`?view=pentests`, spec 9.2): the sidebar keeps its seven tabs, so
 * pentest runs live beside the risks they raise.
 */
function RisksPage() {
  const [view, setView] = useQueryState("view", riskViewParser);

  return (
    <RecordsPage
      actions={view === "pentests" ? pentestActions : undefined}
      create="risk"
      createLabel="New risk"
      title="Risks"
      views={
        <Tabs onValueChange={(next: RiskView) => void setView(next)} value={view}>
          <TabsList aria-label="View">
            <TabsTrigger value="risks">Risks</TabsTrigger>
            <TabsTrigger value="pentests">Pentests</TabsTrigger>
          </TabsList>
        </Tabs>
      }
    >
      {(workspaceId, userId) =>
        view === "pentests" ? (
          <PentestsTable key="pentests" workspaceId={workspaceId} />
        ) : (
          <RisksTable key="risks" userId={userId} workspaceId={workspaceId} />
        )
      }
    </RecordsPage>
  );
}
