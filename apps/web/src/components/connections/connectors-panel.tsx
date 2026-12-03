import { SlackLinkCard } from "./slack-card.tsx";
import { ConnectorMenuTrigger, ConnectorStatus } from "./connector-controls.tsx";
import { ConnectorLogo } from "./connector-logo.tsx";
import { GoogleMailCard } from "./google-mail-card.tsx";
import checkmarkOutline from "@carbon/icons/es/checkmark--outline/16.js";
import type { CatalogEntry } from "@comp/core/api";
import { type Access, customIntegrationId } from "@comp/integrations";
import { desktopBridge } from "@comp/core/desktop";
import { Badge } from "@comp/ui/components/badge";
import { Card } from "@comp/ui/components/card";
import { CardGrid } from "@comp/ui/patterns/card-grid";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  accessLabels,
  type Connection,
  connectionLogosQuery,
  connectionsCollection,
  connectMutation,
  type CustomConnector,
  customConnectorsCollection,
  disconnectMutation,
  personalConnections,
  removeConnectorMutation,
  setAccessMutation,
  workspaceSlack,
} from "../../lib/connections.ts";
import { startConnectMutation } from "../../lib/compliance/vendor-connections.ts";
import { useOpenRecord } from "../../lib/records.ts";

const VerifiedIcon = carbonIcon(checkmarkOutline);

const accessHints: Record<Access, string> = {
  read: "Look things up",
  write: "Also act, after you approve each action",
};

const onError = (error: Error) => toast.error(error.message);

/** Lowercased name, summary and domain, for search. */
function haystack(integration: CatalogEntry) {
  return [integration.name, integration.summary, integration.domain].join(" ").toLowerCase();
}

/**
 * The apps a member connects for themselves (spec 4.7), as a grid of cards. "Yours" shows their
 * personal connections, each with a link to its vendor; "Discover" shows every app. `query`
 * filters both as you type. Link Slack shows when the workspace has installed Slack. Workspace
 * connections (AWS, Google Workspace, Slack itself) live only on vendor sheets.
 */
export function ConnectorsPanel({
  catalog,
  connections,
  customConnectors,
  hasGoogleMail,
  userId,
  workspaceId,
  view,
  query,
}: {
  catalog: readonly CatalogEntry[];
  connections: readonly Connection[];
  customConnectors: readonly CustomConnector[];
  hasGoogleMail: boolean;
  userId: string;
  workspaceId: string;
  view: "yours" | "discover";
  query: string;
}) {
  // The viewer's own connections, by integration: a catalog id, or `custom:<connectorId>`.
  const byIntegration = personalConnections(connections, userId);

  const customById = new Map(
    customConnectors.map((connector) => [customIntegrationId(connector.id), connector]),
  );

  const { data: logos } = useQuery(connectionLogosQuery(userId, workspaceId));
  const needle = query.trim().toLowerCase();
  const slack = workspaceSlack(connections);
  const showSlack = slack !== undefined && "slack link comp direct messages".includes(needle);

  const showGoogleMail =
    (view === "discover" || hasGoogleMail) &&
    "google mail gmail google calendar send and sync email meetings".includes(needle);

  const shown = catalog.filter(
    (integration) =>
      (view === "discover" || byIntegration.has(integration.id)) &&
      haystack(integration).includes(needle),
  );

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading count={shown.length + Number(showGoogleMail) + Number(showSlack)}>
        {view === "yours" ? "Connected" : "All connectors"}
      </SectionHeading>
      {!showSlack && !showGoogleMail && shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {needle
            ? `No connectors match “${query.trim()}”.`
            : "Nothing connected yet. Connect an app from Discover."}
        </p>
      ) : (
        <CardGrid>
          {showSlack && (
            <SlackLinkCard
              logo={logos?.["slack"] ?? null}
              userId={userId}
              workspaceId={workspaceId}
            />
          )}
          {showGoogleMail && (
            <GoogleMailCard workspaceId={workspaceId} logo={logos?.["google-mail"] ?? null} />
          )}
          {shown.map((integration) => {
            const custom = customById.get(integration.id);

            return (
              <IntegrationCard
                key={integration.id}
                workspaceId={workspaceId}
                integration={integration}
                customId={custom?.id}
                logo={logos?.[custom ? custom.key : integration.id] ?? null}
                connection={byIntegration.get(integration.id)}
              />
            );
          })}
        </CardGrid>
      )}
    </section>
  );
}

/** A section title with its item count, as on the Connections page. */
export function SectionHeading({ count, children }: { count: number; children: string }) {
  return (
    <h2 className="flex items-center gap-2 text-base font-medium select-none">
      {children}
      <Badge variant="secondary">{count}</Badge>
    </h2>
  );
}

function IntegrationCard({
  workspaceId,
  integration,
  customId,
  logo,
  connection,
}: {
  workspaceId: string;
  integration: CatalogEntry;
  /** The synced row id, for a custom connector. */
  customId: string | undefined;
  logo: string | null;
  connection: Connection | undefined;
}) {
  const connections = connectionsCollection(workspaceId);
  const customConnectors = customConnectorsCollection(workspaceId);
  const openRecord = useOpenRecord();
  const connect = useMutation({ ...connectMutation, onError });
  const reconnect = useMutation({ ...startConnectMutation, onError });
  const setAccess = useMutation({ ...setAccessMutation, onError });

  const disconnect = useMutation({
    ...disconnectMutation,
    onError,
    onSuccess: () => toast(`${integration.name} is disconnected.`),
  });

  const removeConnector = useMutation({
    ...removeConnectorMutation,
    onError,
    onSuccess: () => toast(`${integration.name} is removed from the workspace.`),
  });

  // Custom connectors can be removed for the whole workspace, from either menu.
  const removeItem = customId ? (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        onClick={() => removeConnector.mutate({ collection: customConnectors, id: customId })}
      >
        Remove from workspace
      </DropdownMenuItem>
    </>
  ) : null;

  // While a change is in flight, show the level being saved.
  const access = setAccess.isPending ? setAccess.variables.access : connection?.access;

  return (
    <Card>
      <div className="flex items-start gap-4 px-5 py-1">
        <ConnectorLogo logo={logo} name={integration.name} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="flex min-w-0 items-center gap-1.5 text-base font-medium">
            <span className="min-w-0 truncate">{integration.name}</span>
            {integration.custom ? null : (
              <VerifiedIcon aria-label="Verified" className="shrink-0 text-muted-foreground" />
            )}
          </h2>
          <p className="truncate text-muted-foreground">{integration.summary}</p>
          {/* One line: the text truncates from the end as the card narrows. */}
          <p className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-muted-foreground">
            {connection && access ? (
              <>
                {connection.status === "needs_reconnect" ? (
                  <span className="shrink-0 text-foreground">Needs reconnect</span>
                ) : (
                  <ConnectorStatus installed />
                )}
                <span aria-hidden className="shrink-0">
                  ·
                </span>
                <span className="min-w-0 shrink truncate">{accessLabels[access]}</span>
                <span aria-hidden className="shrink-0">
                  ·
                </span>
              </>
            ) : (
              // Same line shape as an added card, so a grid of both reads evenly.
              <>
                <ConnectorStatus installed={false} />
                <span aria-hidden className="shrink-0">
                  ·
                </span>
              </>
            )}
            <span className="min-w-0 truncate">{integration.domain}</span>
          </p>
        </div>
        {connection && access ? (
          <DropdownMenu>
            <ConnectorMenuTrigger
              installed
              name={integration.name}
              loading={
                setAccess.isPending ||
                disconnect.isPending ||
                reconnect.isPending ||
                (reconnect.isSuccess && !desktopBridge())
              }
            />
            <DropdownMenuContent align="end">
              {connection.status === "needs_reconnect" ? (
                <>
                  <DropdownMenuItem
                    onClick={() =>
                      reconnect.mutate({
                        vendorId: connection.vendor_id,
                        access: connection.access,
                        connectionId: connection.id,
                      })
                    }
                  >
                    Reconnect
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <DropdownMenuGroup>
                <DropdownMenuLabel>Access</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={access}
                  onValueChange={(next: Access) =>
                    next !== access &&
                    setAccess.mutate({ collection: connections, id: connection.id, access: next })
                  }
                >
                  {(["read", "write"] as const).map((option) => (
                    <DropdownMenuRadioItem key={option} value={option}>
                      <AccessOption access={option} />
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void openRecord("vendor", connection.vendor_id)}>
                Open vendor
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onClick={() => disconnect.mutate({ collection: connections, id: connection.id })}
              >
                Disconnect
              </DropdownMenuItem>
              {removeItem}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <DropdownMenu>
            {/* On the web, success means the page is leaving for the app's sign-in: keep the
                spinner. The desktop app stays put while the system browser signs in. */}
            <ConnectorMenuTrigger
              installed={false}
              name={integration.name}
              loading={
                connect.isPending ||
                removeConnector.isPending ||
                (connect.isSuccess && !desktopBridge())
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Connect {integration.name}</DropdownMenuLabel>
                {(["read", "write"] as const).map((option) => (
                  <DropdownMenuItem
                    key={option}
                    onClick={() => connect.mutate({ integration: integration.id, access: option })}
                  >
                    <AccessOption access={option} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              {removeItem}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </Card>
  );
}

function AccessOption({ access }: { access: Access }) {
  return (
    <span className="flex flex-col">
      <span>{accessLabels[access]}</span>
      <span className="text-xs text-muted-foreground">{accessHints[access]}</span>
    </span>
  );
}
