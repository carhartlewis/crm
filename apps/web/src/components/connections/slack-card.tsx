import { desktopBridge } from "@comp/core/desktop";
import { Card } from "@comp/ui/components/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@comp/ui/components/dropdown-menu";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { slackLinkMutation, slackLinkQuery } from "../../lib/connections.ts";
import { ConnectorMenuTrigger } from "./connector-controls.tsx";
import { ConnectorLogo } from "./connector-logo.tsx";

/**
 * Link Slack (spec 9.1.1): the workspace installed Slack on its vendor sheet; each member links
 * their own Slack user once, so Comp AI answers their direct messages. A member's Slack user is
 * not a connection, so it has no access or vendor of its own.
 */
export function SlackLinkCard({
  logo,
  userId,
  workspaceId,
}: {
  logo: string | null;
  userId: string;
  workspaceId: string;
}) {
  // Prefetched by the route loader; until it answers the card offers Link Slack.
  const { data } = useQuery(slackLinkQuery(userId, workspaceId));
  const linked = data?.linked === true;

  const change = useMutation({
    ...slackLinkMutation,
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, link) => {
      if (!link) toast("Your Slack user is unlinked");
      else if (desktopBridge()) toast("Your Slack user is linked");
    },
  });

  return (
    <Card>
      <div className="flex items-start gap-4 px-5 py-1">
        <ConnectorLogo logo={logo} name="Slack" whiteDisc />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="truncate text-base font-medium">Slack</h2>
          <p className="truncate text-muted-foreground">
            Ask Comp AI in a direct message and approve changes in the thread.
          </p>
          <p className="mt-1 truncate text-muted-foreground">
            {linked
              ? "Your Slack user is linked."
              : "Your workspace installed Slack. Link your Slack user to use it."}
          </p>
        </div>
        <DropdownMenu>
          <ConnectorMenuTrigger
            installed={linked}
            // On the web, a link leaves for Slack's sign-in: keep the spinner until it does.
            loading={change.isPending || (change.isSuccess && change.variables && !desktopBridge())}
            name="Slack"
          />
          <DropdownMenuContent align="end">
            {linked ? (
              <DropdownMenuItem onClick={() => change.mutate(false)} variant="destructive">
                Unlink my Slack user
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={() => change.mutate(true)}>Link Slack</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Card>
  );
}
