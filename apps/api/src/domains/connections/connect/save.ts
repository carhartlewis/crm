import { NoActiveWorkspace } from "@comp/core/api";
import { scanCapability } from "@comp/integrations";
import { Effect } from "effect";
import { Kv } from "../../../platform/kv.ts";
import { ScanQueuePort } from "../../scans/scans-port.ts";
import { VendorLogos } from "../../vendors/vendor-logos.ts";
import { ConnectionSettings } from "../connection-settings.ts";
import { forbidden, type Resolved } from "../connections-access.ts";
import { kvDelete } from "../connections-kv-adapter.ts";
import { isManager, nextConnectionKey, toolsCacheKey } from "../connections-rules.ts";
import type { ConnectionTx } from "../connections-store.ts";
import { sealStoredCredential, type StoredCredential } from "../credentials.ts";
import type { Pending } from "./pending.ts";

/** A connection a connect saved: what `afterSave` needs. */
export interface Saved {
  readonly id: string;
  readonly scan: boolean;
  readonly workspaceId: string;
  readonly vendorId: string;
}

/** Saving a checked connection, and what follows its commit. */
export const makeSave = Effect.gen(function* () {
  const kv = yield* Kv;
  const { sealer } = yield* ConnectionSettings;
  const vendorLogos = yield* VendorLogos;
  const scans = yield* ScanQueuePort;
  // The logo is fetched in the background, owned by the layer's scope.
  const scope = yield* Effect.scope;

  /**
   * Saves a connection after its check: a reconnect of the same row (by id, the member's own
   * personal row, or the workspace row of the same vendor account) or a new row. Records
   * `vendor.connected`. Runs in the caller's transaction.
   */
  const save = Effect.fnUntraced(function* (
    tx: ConnectionTx,
    pending: Pending,
    resolved: Resolved,
    credential: StoredCredential,
    accountKey: string,
    now: Date,
  ) {
    const role = yield* tx.role(pending.workspaceId, pending.userId);

    if (!role)
      return yield* new NoActiveWorkspace({ message: "You are not a member of this workspace." });

    const { entry } = resolved;
    const personal = entry.audience === "personal";

    if (!personal && !isManager(role))
      return yield* forbidden(`Only owners and admins can connect ${entry.name}.`);

    const vendorId =
      pending.vendorId ??
      (yield* tx.vendorFor(
        pending.workspaceId,
        { integration: resolved.integration, name: entry.name, domain: entry.domain },
        now,
      ));

    const rows = yield* tx.connections(pending.workspaceId);

    const existing =
      rows.find((row) => pending.reconnect && row.id === pending.connectionId) ??
      rows.find((row) =>
        personal
          ? row.userId === pending.userId && row.integration === resolved.integration
          : row.userId === null && row.vendorId === vendorId && row.accountKey === accountKey,
      );

    const scan = scanCapability(entry);
    const id = existing?.id ?? pending.connectionId;
    const sealed = yield* sealStoredCredential(sealer, pending.workspaceId, id, credential);

    if (existing) {
      if (existing.userId !== (personal ? pending.userId : null))
        return yield* forbidden("That connection belongs to someone else.");

      const interval = existing.scanIntervalMinutes ?? scan?.defaultIntervalMinutes ?? null;

      yield* tx.update(id, {
        credentials: sealed,
        status: "active",
        lastError: null,
        accountKey,
        access: pending.access ?? existing.access,
        connectedById: pending.userId,
        scanIntervalMinutes: scan ? interval : null,
        nextScanAt: scan ? now : null,
        updatedAt: now,
      });
    } else {
      const taken = new Set(rows.filter((row) => row.userId === null).map((row) => row.key));

      yield* tx.insert({
        id,
        workspaceId: pending.workspaceId,
        vendorId,
        integration: resolved.integration,
        userId: personal ? pending.userId : null,
        key: personal ? resolved.key : nextConnectionKey(resolved.key, taken),
        accountKey,
        access: pending.access ?? "read",
        status: "active",
        lastError: null,
        credentials: sealed,
        scanIntervalMinutes: scan ? scan.defaultIntervalMinutes : null,
        nextScanAt: scan ? now : null,
        lastScanAt: null,
        connectedById: pending.userId,
        createdAt: now,
        updatedAt: now,
      });
    }

    yield* tx.event(pending.workspaceId, {
      type: "vendor.connected",
      subjectId: vendorId,
      actorUserId: pending.userId,
      payload: { connectionId: id, integration: resolved.integration },
    });

    const saved: Saved = {
      id,
      scan: scan !== undefined,
      workspaceId: pending.workspaceId,
      vendorId,
    };

    return saved;
  });

  /**
   * After a save commits: a fresh tool list, the vendor's logo (a vendor this connection made has
   * none yet), and the first scan of a scan entry.
   */
  const afterSave = Effect.fnUntraced(function* (saved: Saved) {
    yield* Effect.forkIn(vendorLogos.ensure(saved.workspaceId, saved.vendorId), scope);
    yield* kvDelete(kv, toolsCacheKey(saved.id));

    if (!saved.scan) return;

    yield* scans
      .enqueue(saved.id, "connect")
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning(`connections: the first scan of ${saved.id} did not start`, cause),
        ),
      );
  });

  return { save, afterSave };
});
