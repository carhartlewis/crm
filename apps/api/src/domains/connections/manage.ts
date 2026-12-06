import { Invalid, type UpdateConnection } from "@comp/core/api";
import { isScanInterval, scanCapability } from "@comp/integrations";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import { ScanQueuePort } from "../scans/scans-port.ts";
import { ConnectionSettings } from "./connection-settings.ts";
import type { Actor } from "./connections.ts";
import { callerIn, forbidden, invalid, resolveEntry, visible } from "./connections-access.ts";
import { kvDelete } from "./connections-kv-adapter.ts";
import { isManager, nextScanAt, toInfo, toolsCacheKey } from "./connections-rules.ts";
import { ConnectionStore, type ConnectionPatch } from "./connections-store.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** A member's view of their connections, and the changes they make to one (spec 9.1.3). */
export const makeManage = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const kv = yield* Kv;
  const { entries } = yield* ConnectionSettings;
  const scans = yield* ScanQueuePort;

  const dropToolsCache = (connectionId: string) => kvDelete(kv, toolsCacheKey(connectionId));

  const list = Effect.fn("Connections.list")(function* (actor: Actor) {
    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);
        const rows = yield* tx.connections(caller.workspaceId);

        return rows
          .filter((row) => row.userId === null || row.userId === caller.userId)
          .map(toInfo);
      }),
    );

    return result;
  }, dieOnStoreError);

  const update = Effect.fn("Connections.update")(function* (
    actor: Actor,
    connectionId: string,
    input: typeof UpdateConnection.Type,
  ) {
    const now = yield* DateTime.nowAsDate;

    const written = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);
        const row = yield* visible(tx, caller.workspaceId, caller.userId, connectionId);
        const resolved = yield* resolveEntry(tx, entries, caller.workspaceId, row.integration);
        const workspace = row.userId === null;

        if (workspace && !isManager(caller.role))
          return yield* forbidden("Only owners and admins can change a workspace connection.");

        if (!workspace && (input.scan_interval_minutes !== undefined || input.paused !== undefined))
          return yield* invalid("Only workspace connections have a scan interval or a pause.");

        if (
          input.access === undefined &&
          input.scan_interval_minutes === undefined &&
          input.paused === undefined
        )
          return yield* invalid("Nothing to change.");

        // Only a reconnect brings a lost connection back (spec 9.1.3): a pause and a resume
        // would start its tools and scans again on the same dead credentials.
        if (input.paused !== undefined && row.status === "needs_reconnect")
          return yield* invalid("Reconnect the connection first.");

        const patch: Mutable<ConnectionPatch> = { updatedAt: now };
        let interval = row.scanIntervalMinutes;

        if (input.access !== undefined) patch.access = input.access;

        if (input.scan_interval_minutes !== undefined) {
          if (!resolved || !scanCapability(resolved.entry))
            return yield* invalid("This connection has no scans.");

          if (!isScanInterval(input.scan_interval_minutes))
            return yield* invalid("Scan every 1 hour to 30 days.");

          interval = input.scan_interval_minutes;
          patch.scanIntervalMinutes = interval;
        }

        let status = row.status;

        if (input.paused === true) status = "paused";

        if (input.paused === false && row.status === "paused") status = "active";

        patch.status = status;

        if (
          interval !== null &&
          (input.scan_interval_minutes !== undefined || status !== row.status)
        )
          patch.nextScanAt = nextScanAt(row.lastScanAt, interval, now);

        yield* tx.update(row.id, patch);

        return { id: row.id, dropCache: input.access !== undefined || status !== row.status };
      }),
    );

    if (written.result.dropCache) yield* dropToolsCache(written.result.id);

    return { txid: written.txid };
  }, dieOnStoreError);

  const disconnect = Effect.fn("Connections.disconnect")(function* (
    actor: Actor,
    connectionId: string,
  ) {
    const written = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);
        const row = yield* visible(tx, caller.workspaceId, caller.userId, connectionId);

        if (row.userId === null && !isManager(caller.role))
          return yield* forbidden("Only owners and admins can disconnect a workspace connection.");

        // The row and its credentials go; its findings stay, without the connection.
        yield* tx.remove(row.id);

        yield* tx.event(caller.workspaceId, {
          type: "vendor.disconnected",
          subjectId: row.vendorId,
          actorUserId: caller.userId,
          payload: { connectionId: row.id, integration: row.integration },
        });
      }),
    );

    yield* dropToolsCache(connectionId);

    return { txid: written.txid };
  }, dieOnStoreError);

  const scan = Effect.fn("Connections.scan")(function* (actor: Actor, connectionId: string) {
    yield* store.transact((tx) =>
      Effect.gen(function* () {
        const caller = yield* callerIn(tx, actor);
        const row = yield* visible(tx, caller.workspaceId, caller.userId, connectionId);
        const resolved = yield* resolveEntry(tx, entries, caller.workspaceId, row.integration);

        if (row.userId !== null || !resolved || !scanCapability(resolved.entry))
          return yield* invalid("This connection has no scans.");

        if (row.status === "paused") return yield* invalid("Resume the connection to scan it.");

        if (row.status === "needs_reconnect")
          return yield* invalid("Reconnect the connection to scan it.");
      }),
    );

    const started = yield* scans
      .enqueue(connectionId, "manual", actor.userId)
      .pipe(Effect.mapError((error) => new Invalid({ message: error.message })));

    return { scan_id: started.scanId, active: started.active, txid: started.txid };
  }, dieOnStoreError);

  return { list, update, disconnect, scan };
});
