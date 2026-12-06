import { NotFound, type StartConnection } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { Access } from "@comp/integrations";
import { Effect } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { ConnectionSettings } from "../connection-settings.ts";
import type { Actor } from "../connections.ts";
import {
  callerIn,
  forbidden,
  invalid,
  notFound,
  resolveEntry,
  visible,
} from "../connections-access.ts";
import { canManageConnection, isManager } from "../connections-rules.ts";
import { ConnectionStore, type ConnectionRow } from "../connections-store.ts";
import { makeBegin } from "./begin.ts";
import type { Pending } from "./pending.ts";

const newConnectionId = () => createId(ID_PREFIXES.connection);

/** Connect from the vendor sheet, and from Personal settings (spec 9.1.3). */
export const makeStart = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const { entries } = yield* ConnectionSettings;
  const begin = yield* makeBegin;

  const start = Effect.fn("Connections.start")(function* (
    actor: Actor,
    vendorId: string,
    input: typeof StartConnection.Type,
  ) {
    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);
        const vendor = yield* tx.vendor(caller.workspaceId, vendorId);

        if (!vendor) return yield* notFound("vendor");

        if (vendor.status === "archived")
          return yield* invalid("Restore the vendor before you connect it.");

        const resolved = vendor.integration
          ? yield* resolveEntry(tx, entries, caller.workspaceId, vendor.integration)
          : null;

        if (!resolved) return yield* invalid(`${vendor.name} has no integration to connect.`);

        let reconnect: ConnectionRow | null = null;

        if (input.connection_id !== undefined) {
          reconnect = yield* visible(tx, caller.workspaceId, caller.userId, input.connection_id);

          if (reconnect.vendorId !== vendor.id) return yield* notFound("connection");
        }

        const audience = resolved.entry.audience;

        if (
          !canManageConnection(caller.role, caller.userId, {
            audience,
            ownerId: reconnect ? reconnect.userId : caller.userId,
          })
        )
          return yield* forbidden(`Only owners and admins can connect ${resolved.entry.name}.`);

        const own =
          audience === "personal" && !reconnect
            ? (yield* tx.connections(caller.workspaceId)).find(
                (row) => row.userId === caller.userId && row.integration === resolved.integration,
              )
            : undefined;

        const target = reconnect ?? own ?? null;

        const pending: Pending = {
          workspaceId: caller.workspaceId,
          userId: caller.userId,
          connectionId: target?.id ?? newConnectionId(),
          vendorId: vendor.id,
          integration: resolved.integration,
          access: input.access ?? null,
          reconnect: target !== null,
        };

        return { resolved, pending };
      }),
    );

    return yield* begin(result.pending, result.resolved);
  }, dieOnStoreError);

  const startPersonal = Effect.fn("Connections.startPersonal")(function* (
    actor: Actor,
    input: { readonly integration: string; readonly access?: Access | undefined },
  ) {
    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);
        const resolved = yield* resolveEntry(tx, entries, caller.workspaceId, input.integration);

        if (!resolved) return yield* new NotFound({ message: "No such app" });

        const personal = resolved.entry.audience === "personal";

        if (!personal && !isManager(caller.role))
          return yield* forbidden(`Only owners and admins can connect ${resolved.entry.name}.`);

        const own = personal
          ? (yield* tx.connections(caller.workspaceId)).find(
              (row) => row.userId === caller.userId && row.integration === resolved.integration,
            )
          : undefined;

        const pending: Pending = {
          workspaceId: caller.workspaceId,
          userId: caller.userId,
          connectionId: own?.id ?? newConnectionId(),
          vendorId: own?.vendorId ?? null,
          integration: resolved.integration,
          access: input.access ?? null,
          reconnect: own !== undefined,
        };

        return { resolved, pending };
      }),
    );

    return yield* begin(result.pending, result.resolved);
  }, dieOnStoreError);

  return { start, startPersonal };
});
