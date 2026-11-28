import { ConnectorMenuTrigger, ConnectorStatus } from "./connector-controls.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@crm/ui/components/dropdown-menu";
import { Button } from "@crm/ui/components/button";
import {
  Card,
  CardContent,
  StackedCard,
  CardTitle,
  CardDescription,
} from "@crm/ui/components/card";
import { ConnectorLogo } from "./connector-logo.tsx";
import { eq, useLiveQuery } from "@tanstack/react-db";

import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  connectionLogosQuery,
  connectionsCollection,
  slackConnectionMutation,
} from "../../lib/connections.ts";

export function SlackCard({ connected, logo }: { connected: boolean; logo: string | null }) {
  const change = useMutation({
    ...slackConnectionMutation,
    onError: (e) => toast.error(e.message),
  });

  return (
    <Card>
      <div className="flex items-start gap-4 px-5 py-1">
        <ConnectorLogo logo={logo} name="Slack" whiteDisc />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="truncate text-base font-medium">Slack</h2>
          <p className="truncate text-muted-foreground">
            Ask CRM in a direct message and approve changes in the thread.
          </p>
          <p className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-muted-foreground">
            <ConnectorStatus installed={connected} />
            <span aria-hidden className="shrink-0">
              ·
            </span>
            <span className="min-w-0 truncate">by Slack</span>
          </p>
        </div>
        <DropdownMenu>
          <ConnectorMenuTrigger installed={connected} name="Slack" loading={change.isPending} />
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              variant={connected ? "destructive" : "default"}
              onClick={() => change.mutate(connected)}
            >
              {connected ? "Disconnect" : "Connect Slack"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Card>
  );
}

export function SidebarSlackCard({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const { data, isReady } = useLiveQuery({
    query: (q) =>
      q
        .from({ connection: connectionsCollection(workspaceId) })
        .where(({ connection }) => eq(connection.integration, "@native/slack")),
  });

  const { data: logos } = useQuery(connectionLogosQuery(userId, workspaceId));

  const change = useMutation({
    ...slackConnectionMutation,
    onError: (error) => toast.error(error.message),
  });

  if (!isReady || data?.length) return null;

  return (
    <StackedCard beam="continuous" size="sm">
      <CardContent>
        <div className="flex items-center gap-3">
          <ConnectorLogo logo={logos?.["@native/slack"] ?? null} name="Slack" whiteDisc />
          <div className="min-w-0">
            <CardTitle>Slack</CardTitle>
            <CardDescription>Ask CRM in a direct message</CardDescription>
          </div>
        </div>
      </CardContent>
      <CardContent>
        <Button
          className="w-full"
          size="sm"
          loading={change.isPending}
          onClick={() => change.mutate(false)}
        >
          Connect Slack
        </Button>
      </CardContent>
    </StackedCard>
  );
}
