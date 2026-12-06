import { Forbidden, Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import {
  customConnectorIdOf,
  customIntegration,
  customIntegrationId,
  type Integration,
} from "@comp/integrations";
import { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { Actor } from "./connections.ts";
import type { ConnectionTx } from "./connections-store.ts";

/** Who may read and change which connection, inside one transaction (spec 9.1.3, 12). */

export const notFound = (what: string) => new NotFound({ message: `No ${what} with that id.` });
export const invalid = (message: string) => new Invalid({ message });
export const forbidden = (message: string) => new Forbidden({ message });

const noWorkspace = () =>
  new NoActiveWorkspace({ message: "Choose a workspace you belong to first" });

/** The verified caller, or a refusal. */
export const callerIn = Effect.fnUntraced(function* (tx: ConnectionTx, actor: Actor) {
  const workspaceId = actor.activeWorkspaceId;

  if (!workspaceId) return yield* noWorkspace();

  const role = yield* tx.role(workspaceId, actor.userId);

  if (!role) return yield* noWorkspace();

  return { workspaceId, userId: actor.userId, role };
});

/** A visible connection: the workspace's, or the caller's own personal one. */
export const visible = Effect.fnUntraced(function* (
  tx: ConnectionTx,
  workspaceId: string,
  userId: string,
  id: string,
) {
  const row = yield* tx.connection(workspaceId, id);

  if (!row || (row.userId !== null && row.userId !== userId)) return yield* notFound("connection");

  return row;
});

/** An entry as one connection uses it: its stored integration and its default key. */
export interface Resolved {
  readonly entry: Integration;
  /** What `connection.integration` stores: the catalog id or `custom:<connectorId>`. */
  readonly integration: string;
  readonly key: string;
}

/** A catalog id, `custom:<connectorId>` or a custom connector's key, as its entry. */
export const resolveEntry = Effect.fnUntraced(function* (
  tx: ConnectionTx,
  entries: readonly Integration[],
  workspaceId: string,
  value: string,
): Effect.fn.Return<Resolved | null, StoreError> {
  const builtIn = entries.find((entry) => entry.id === value);

  if (builtIn) return { entry: builtIn, integration: builtIn.id, key: builtIn.id };

  const connectorId = customConnectorIdOf(value);
  const connectors = yield* tx.customConnectors(workspaceId);

  const connector = connectors.find((row) =>
    connectorId ? row.id === connectorId : row.key === value,
  );

  if (!connector) return null;

  return {
    entry: customIntegration(connector),
    integration: customIntegrationId(connector.id),
    key: connector.key,
  };
});
