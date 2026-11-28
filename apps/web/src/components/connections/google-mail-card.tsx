import { useMailState } from "../../lib/mail-status.ts";
import { connectionLogosQuery } from "../../lib/connection-logos.ts";
import { ConnectorLogo } from "./connector-logo.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@crm/ui/components/button";
import { ConnectorMenuTrigger, ConnectorStatus } from "./connector-controls.tsx";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuContent,
} from "@crm/ui/components/dropdown-menu";
import { desktopBridge } from "@crm/core/desktop";
import {
  Card,
  StackedCard,
  CardContent,
  CardTitle,
  CardDescription,
} from "@crm/ui/components/card";
import { connectMailMutation, disconnectMailMutation } from "../../lib/session.ts";

export function GoogleMailCard({
  sidebar,
  workspaceId,
  logo = null,
}: {
  workspaceId: string;
  sidebar?: { userId: string; workspaceId: string };
  logo?: string | null;
}) {
  const grant = useMailState(workspaceId);
  const state = grant?.mailState;

  const signIn = useMutation({
    ...connectMailMutation,
    onError: (error) => toast.error(error.message),
  });

  const disconnect = useMutation({
    ...disconnectMailMutation,
    onError: (error) => toast.error(error.message),
    onSuccess: () => toast.success("Google Mail disconnected."),
  });

  const connected = state === "connected" || state === "paused";

  const missing = connected ? grant?.missingGoogleAccess : null;

  const permissionTitle =
    missing === "calendar"
      ? "Google Calendar"
      : missing === "mail_and_calendar"
        ? "Google Mail & Calendar"
        : "Google Mail";

  if (sidebar && (!state || (connected && !missing))) return null;

  const installed = connected || state === "read_only" || state === "needs_reconnect";

  const connect = () =>
    signIn.mutate({ returnTo: window.location.pathname + window.location.search });

  const loading = signIn.isPending || (signIn.isSuccess && !desktopBridge());

  const connectLabel =
    state === "needs_reconnect" ? "Reconnect Google Mail" : "Connect Google Mail";

  if (sidebar)
    return (
      <StackedCard beam="continuous" size="sm">
        <CardContent>
          <div className="flex items-center gap-3">
            <SidebarGoogleLogo {...sidebar} />
            <div className="min-w-0">
              <CardTitle>{permissionTitle}</CardTitle>
              <CardDescription>
                {missing
                  ? "Read access needed"
                  : state === "needs_reconnect"
                    ? "Access expired"
                    : state === "read_only"
                      ? "Send access needed"
                      : state === "disconnected"
                        ? "Disconnected"
                        : "Connect your mailbox"}
              </CardDescription>
            </div>
          </div>
        </CardContent>
        <CardContent>
          <Button className="w-full" size="sm" loading={loading} onClick={connect}>
            {missing ? "Update Google permissions" : connectLabel}
          </Button>
        </CardContent>
      </StackedCard>
    );

  return (
    <Card>
      <div className="flex items-start gap-4 px-5 py-1">
        <ConnectorLogo logo={logo} name="Google" whiteDisc />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
          <h2 className="truncate text-base font-medium">Google Mail</h2>
          <p className="truncate text-muted-foreground">
            Send and sync email, and read your Google Calendar.
          </p>
          <p className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-muted-foreground">
            <ConnectorStatus installed={installed} />
            <span aria-hidden className="shrink-0">
              ·
            </span>
            <span className="min-w-0 truncate">
              {state === "paused"
                ? "Sync paused"
                : state === "needs_reconnect"
                  ? "Reconnect required"
                  : state === "read_only"
                    ? "Read only"
                    : "by Google"}
            </span>
          </p>
        </div>
        <DropdownMenu>
          <ConnectorMenuTrigger
            installed={installed}
            name="Google Mail"
            loading={loading || disconnect.isPending}
          />
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={connect}>
              {connected ? "Update Google permissions" : connectLabel}
            </DropdownMenuItem>
            {installed && (
              <DropdownMenuItem variant="destructive" onClick={() => disconnect.mutate()}>
                Disconnect
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Card>
  );
}

function SidebarGoogleLogo({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const { data } = useQuery(connectionLogosQuery(userId, workspaceId));

  return <ConnectorLogo logo={data?.["google-mail"] ?? null} name="Google" whiteDisc />;
}
