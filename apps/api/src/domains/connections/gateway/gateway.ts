import type { ConnectionLostCode } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { Kv } from "../../../platform/kv.ts";
import { makeRunner } from "../../../platform/runtime.ts";
import { ConnectionSettings } from "../connection-settings.ts";
import type { GatewayPrincipal } from "../connections.ts";
import { resolveEntry } from "../connections-access.ts";
import { kvDelete } from "../connections-kv-adapter.ts";
import { toolsCacheKey, trimError } from "../connections-rules.ts";
import { type ConnectionRow, ConnectionStore } from "../connections-store.ts";
import { makeCredentialReads } from "../credential-reads.ts";
import { ConnectionUpstreams } from "../upstreams.ts";
import { gatewayConnections as gatewayConnectionOf } from "./gateway-adapter.ts";

/**
 * The gateway's view of connections (spec 9.1.4): the caller's usable connections with tools, a
 * workflow step's granted one, and the editor's list. A refused grant marks a connection lost.
 */
export const makeGateway = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const kv = yield* Kv;
  const settings = yield* ConnectionSettings;
  const upstreams = yield* ConnectionUpstreams;
  const { opened, persist } = yield* makeCredentialReads;
  const runner = yield* makeRunner();

  /**
   * A failed refresh, role assume or upstream sign-in (spec 9.1.3): `needs_reconnect`, the error,
   * and one `vendor.connection_lost`. Tools and scans stop until a reconnect.
   */
  const lost = Effect.fn("Connections.lost")(function* (
    connectionId: string,
    code: ConnectionLostCode,
    error: string,
  ) {
    const now = yield* DateTime.nowAsDate;

    const { result: changed } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const row = yield* tx.connectionById(connectionId);

        // Once per failure: a connection that already needs a reconnect records nothing new.
        if (!row || row.status !== "active") return false;

        yield* tx.update(row.id, {
          status: "needs_reconnect",
          lastError: trimError(error),
          updatedAt: now,
        });

        yield* tx.event(row.workspaceId, {
          type: "vendor.connection_lost",
          subjectId: row.vendorId,
          dedupeKey: DEDUPE_KEYS.connectionLost(row.id, now),
          payload: { connectionId: row.id, integration: row.integration, code },
        });

        return true;
      }),
    );

    if (changed) yield* kvDelete(kv, toolsCacheKey(connectionId));
  }, dieOnStoreError);

  const toGateway = gatewayConnectionOf({ runner, settings, upstreams, kv, opened, persist, lost });

  /** The rows' connections with tools; a row that does not open is logged and left out. */
  const usable = Effect.fnUntraced(function* (rows: readonly ConnectionRow[], workspaceId: string) {
    const connections = yield* Effect.forEach(
      rows,
      (row) =>
        row.status !== "active"
          ? Effect.succeed(null)
          : store
              .transact((tx) => resolveEntry(tx, settings.entries, workspaceId, row.integration))
              .pipe(
                Effect.flatMap(({ result }) =>
                  result ? toGateway(row, result) : Effect.succeed(null),
                ),
                Effect.catch((cause) =>
                  Effect.logWarning(`connections: ${row.id} could not be opened`, cause).pipe(
                    Effect.as(null),
                  ),
                ),
              ),
      { concurrency: "unbounded" },
    );

    return connections.filter((connection) => connection !== null);
  });

  /**
   * The workspace's active connections with tools, plus the caller's own personal ones. Empty for
   * a non-member and for a workflow's agent step.
   */
  const gatewayConnections = Effect.fn("Connections.gatewayConnections")(function* (
    principal: GatewayPrincipal,
  ) {
    // A workflow reaches apps only through a step's app grant on a workspace connection
    // (`stepConnection`, spec 9.1.4 and 10). An agent step's session carries no grant, so it
    // reaches no app: not the workspace's, and never the acting member's personal ones.
    if (principal.agentOrigin === "workflow") return [];

    const { result: rows } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        if (!(yield* tx.role(principal.workspaceId, principal.userId))) return [];

        return (yield* tx.connections(principal.workspaceId)).filter(
          (row) => row.userId === null || row.userId === principal.userId,
        );
      }),
    );

    return yield* usable(rows, principal.workspaceId);
  }, dieOnStoreError);

  /** One workspace connection with tools, for a workflow step's grant; null when it is not one. */
  const stepConnection = Effect.fn("Connections.stepConnection")(function* (
    workspaceId: string,
    connectionId: string,
  ) {
    const { result: row } = yield* store.transact((tx) => tx.connection(workspaceId, connectionId));

    // Personal connections are not grantable (spec 9.1.4).
    if (!row || row.userId !== null) return null;

    const [connection] = yield* usable([row], workspaceId);

    return connection ?? null;
  }, dieOnStoreError);

  /** The workspace connections with tools, for the workflow editor (keyed by connection id). */
  const workspaceToolConnections = Effect.fn("Connections.workspaceToolConnections")(function* (
    workspaceId: string,
  ) {
    const { result: rows } = yield* store.transact((tx) => tx.connections(workspaceId));

    return yield* usable(
      rows.filter((row) => row.userId === null),
      workspaceId,
    );
  }, dieOnStoreError);

  return { lost, gatewayConnections, stepConnection, workspaceToolConnections };
});
