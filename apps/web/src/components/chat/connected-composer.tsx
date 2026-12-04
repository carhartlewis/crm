import { customIntegrationId, integrationById } from "@comp/integrations";
import { useLiveQuery } from "@tanstack/react-db";
import { useQuery, useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { rememberConnect } from "../../lib/composer-connections.ts";
import {
  catalogOf,
  connectMutation,
  connectionLogosQuery,
  connectionsCollection,
  customConnectorsCollection,
} from "../../lib/connections.ts";
import { useMailState } from "../../lib/mail-status.ts";
import type { ComposerApp } from "./composer-menu-row.tsx";
import { Composer, type ComposerProps } from "./composer.tsx";

export function ConnectedComposer({
  workspaceId,
  userId,
  ...props
}: ComposerProps & { workspaceId: string; userId: string }) {
  const connect = useMutation({
    ...connectMutation,
    onError: (error) => toast.error(error.message),
  });

  const google = useMailState(workspaceId);
  const { data: logos } = useQuery(connectionLogosQuery(userId, workspaceId));

  const { data = [] } = useLiveQuery({
    query: (q) => q.from({ connection: connectionsCollection(workspaceId) }),
  });

  const { data: custom = [] } = useLiveQuery({
    query: (q) => q.from({ connector: customConnectorsCollection(workspaceId) }),
  });

  const customById = new Map(custom.map((row) => [customIntegrationId(row.id), row]));
  const visible = data.filter((row) => !row.user_id || row.user_id === userId);
  const installed = new Set(visible.map((row) => row.integration));

  const connected: ComposerApp[] = visible.flatMap((row) => {
    const app = integrationById(row.integration);

    if (row.status !== "active") return [];

    return [
      {
        id: `connection:${row.id}`,
        key: row.key,
        name: app?.name ?? customById.get(row.integration)?.name ?? row.key,
        description: visible.some(
          (other) => other.id !== row.id && other.integration === row.integration,
        )
          ? row.key
          : (app?.summary ?? row.key),
        logo: logos?.[customById.get(row.integration)?.key ?? row.integration],
      },
    ];
  });

  if (google?.mailState === "connected" || google?.mailState === "read_only") {
    connected.push({
      id: "mailbox:google",
      name: "Google account",
      key: "my connected Google account",
      description: "Mail and calendar permissions",
      logo: logos?.["google-mail"],
    });
  }

  const available = catalogOf(custom)
    .filter((app) => !installed.has(app.id))
    .map((app) => ({
      id: `discover:${app.id}`,
      name: app.name,
      description: app.summary,
      logo: logos?.[customById.get(app.id)?.key ?? app.id],
      open: (position: number) => {
        if (!connect.isPending)
          connect.mutate({
            integration: app.id,
            access: "read",
            beforeRedirect: () =>
              rememberConnect(
                props.draftKey,
                app.id,
                app.name,
                logos?.[customById.get(app.id)?.key ?? app.id] ?? null,
                position,
              ),
          });
      },
    }));

  return <Composer showUpload {...props} connections={[...connected, ...available]} />;
}
