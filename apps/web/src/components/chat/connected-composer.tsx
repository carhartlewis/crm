import { integrationById } from "@comp/integrations";
import { useLiveQuery } from "@tanstack/react-db";
import { connectionsCollection } from "../../lib/connections.ts";
import { Composer, type ComposerProps } from "./composer.tsx";

/** Only active accounts with tools can be referenced in an ordinary chat. */
export function ConnectedComposer({
  workspaceId,
  userId,
  ...props
}: ComposerProps & { workspaceId: string; userId: string }) {
  const { data } = useLiveQuery({
    query: (q) => q.from({ connection: connectionsCollection(workspaceId) }),
  });

  const connections = (data ?? [])
    .filter(
      (row) =>
        row.status === "active" &&
        (!row.user_id || row.user_id === userId) &&
        (row.integration.startsWith("custom:") ||
          integrationById(row.integration)?.capabilities.some((cap) => cap.kind === "tools")),
    )
    .map((row) => row.key);

  return <Composer showUpload {...props} connections={connections} />;
}
