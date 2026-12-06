import { scanCapability } from "@comp/integrations";
import { Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { ConnectionSettings } from "./connection-settings.ts";
import type { ScanSession } from "./connections.ts";
import { resolveEntry } from "./connections-access.ts";
import { RESEAL_PAGE } from "./connections-rules.ts";
import { type ConnectionRow, ConnectionStore } from "./connections-store.ts";
import {
  isSealed,
  openStoredCredential,
  sealStoredCredential,
  type StoredCredential,
} from "./credentials.ts";
import type { CredentialUnreadable } from "./errors.ts";

/** A credential that does not open is corrupt data: a logged defect, never an answer. */
export const dieOnUnreadable = <A, E, R>(self: Effect.Effect<A, E | CredentialUnreadable, R>) =>
  self.pipe(Effect.catchTag("CredentialUnreadable", (error) => Effect.die(error)));

/**
 * Reading and writing connections' sealed credentials (spec 9.1.3, 9.1.5). Only this module opens
 * them: for the gateway, a scan, and the Slack channel. A phase 1 value is sealed again on its
 * first read, and `resealLegacy` seals every one at start.
 */
export const makeCredentialReads = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const { sealer, legacy, entries } = yield* ConnectionSettings;

  /** Opens a row's credential; a phase 1 value is sealed again and written back first. */
  const opened = Effect.fnUntraced(function* (row: ConnectionRow) {
    const result = yield* openStoredCredential(
      sealer,
      legacy,
      row.workspaceId,
      row.id,
      row.credentials,
    );

    const resealed = result.resealed;

    if (resealed) yield* store.transact((tx) => tx.update(row.id, { credentials: resealed }));

    return result.credential;
  });

  /** Seals a renewed credential onto its row. */
  const persist = Effect.fnUntraced(function* (row: ConnectionRow, credential: StoredCredential) {
    const sealed = yield* sealStoredCredential(sealer, row.workspaceId, row.id, credential);

    yield* store.transact((tx) => tx.update(row.id, { credentials: sealed }));
  });

  /** One row sealed again in its own transaction; null when it needs nothing. */
  const resealOne = (id: string) =>
    store.transact((tx) =>
      Effect.gen(function* () {
        const row = yield* tx.connectionById(id);

        if (!row || isSealed(row.credentials)) return null;

        const upgraded = yield* openStoredCredential(
          sealer,
          legacy,
          row.workspaceId,
          row.id,
          row.credentials,
        ).pipe(Effect.catchTag("CredentialUnreadable", () => Effect.succeed(null)));

        if (!upgraded?.resealed) return "unreadable" as const;

        yield* tx.update(row.id, { credentials: upgraded.resealed });

        return "resealed" as const;
      }),
    );

  /**
   * Seals every phase 1 credential again in this format (spec 9.1.3), so no old value stays at
   * rest. A row the old cipher cannot open is left and counted.
   */
  const resealLegacy = Effect.fn("Connections.resealLegacy")(function* () {
    const counts = { resealed: 0, unreadable: 0 };
    let after = "";

    for (;;) {
      const { result: ids } = yield* store.transact((tx) => tx.unsealedIds(after, RESEAL_PAGE));

      if (ids.length === 0) return counts;

      // One row at a time, each in its own transaction.
      for (const id of ids) {
        after = id;

        const { result } = yield* resealOne(id);

        if (result) counts[result] += 1;
      }
    }
  }, dieOnStoreError);

  /** For a scan job: null unless the connection is active and its entry scans. */
  const scanSession = Effect.fn("Connections.scanSession")(
    function* (connectionId: string) {
      const { result } = yield* store.transact((tx) =>
        Effect.gen(function* () {
          const row = yield* tx.connectionById(connectionId);

          if (!row || row.status !== "active" || row.userId !== null) return null;

          const resolved = yield* resolveEntry(tx, entries, row.workspaceId, row.integration);
          const scan = resolved ? scanCapability(resolved.entry) : undefined;

          return scan ? { row, scan } : null;
        }),
      );

      if (!result) return null;

      const { row, scan } = result;

      const session: ScanSession = {
        connectionId: row.id,
        workspaceId: row.workspaceId,
        vendorId: row.vendorId,
        integration: row.integration,
        provider: scan.provider,
        accountKey: row.accountKey,
        scanIntervalMinutes: row.scanIntervalMinutes ?? scan.defaultIntervalMinutes,
        credential: yield* opened(row),
      };

      return session;
    },
    dieOnUnreadable,
    dieOnStoreError,
  );

  return { opened, persist, resealLegacy, scanSession };
});
