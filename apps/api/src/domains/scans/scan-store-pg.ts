import type { Db } from "@comp/core/db";
import { DEDUPE_KEYS } from "@comp/core/events";
import { Effect } from "effect";
import { StoreError, storeCall } from "../../platform/failures.ts";
import { type DbTx, transactWithTxid } from "../../platform/txid.ts";
import { Refusal } from "../compliance/context.ts";
import type { HubRecorder } from "../hub/hub-recorder-adapter.ts";
import { callerIn } from "../compliance/context-pg.ts";
import { completeScan, nextScanAfter } from "./scan-import-pg.ts";
import {
  failScanRun,
  insertScanRun,
  SCAN_CHECK_KEY,
  scanCheckIn,
  startScanRun,
} from "./scan-runs-pg.ts";
import type { ScanStoreService } from "./scan-store.ts";

/**
 * `ScanStore` on Postgres. The partial indexes carry the hot reads: `connection_next_scan` for the
 * tick, `vendor_scan_active` for one active scan per connection (an insert that conflicts returns
 * the scan that runs), and `vendor_scan_lease` for ended leases. Events go to the outbox in the
 * transaction that writes their rows, and the hub wakes after the commit. Each method is one
 * `storeCall`.
 */

const TEXT = "pg/text@1";
const TIME = "pg/timestamptz-date@1";

/** Fails a scan that still runs, and moves its connection's next scan one interval on. */
async function failIn(tx: DbTx, scanId: string, code: string, error: string, now: Date) {
  const rows = await tx.query(
    tx.raw.sql`UPDATE vendor_scan SET status = 'failed', error_code = ${code}, error = ${error},
        finished_at = ${now.toISOString()}::timestamptz, leased_until = NULL
      WHERE id = ${scanId} AND status IN ('queued', 'running', 'importing')
      RETURNING connection_id`
      .returnsRow({ connection_id: TEXT })
      .build(),
  );

  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- at most one row.
    if (row.connection_id) await nextScanAfter(tx, row.connection_id, now);

    // Its run of the scan check fails with it (ADR 0057).
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await failScanRun(tx, scanId, code, error);
  }
}

export function pgScanStore(db: Db, hub: HubRecorder): ScanStoreService {
  return {
    scanNowConnection: (actor, connectionId) =>
      Effect.tryPromise({
        try: () =>
          db.transaction(async (tx) => {
            const caller = await callerIn(tx, actor);

            return tx.orm.public.Connection.where({
              workspaceId: caller.workspaceId,
              id: connectionId,
            })
              .select("userId", "scanIntervalMinutes", "status")
              .first();
          }),
        // A refusal is the caller's: no active workspace, or not its member.
        catch: (cause) =>
          cause instanceof Refusal
            ? cause.error
            : new StoreError({ operation: "scans.scanNowConnection", cause }),
      }),

    start: ({ id, connectionId, trigger, now, startedBy }) =>
      storeCall("scans.start", async () => {
        const written = await transactWithTxid(db, async (tx) => {
          const connection = await tx.orm.public.Connection.where({ id: connectionId })
            .select("id", "workspaceId", "vendorId", "scanIntervalMinutes", "status")
            .first();

          if (
            !connection ||
            connection.scanIntervalMinutes === null ||
            connection.status !== "active"
          )
            return null;

          // A paused scan check starts no scan (ADR 0057); a due connection stays due.
          if ((await scanCheckIn(tx, connection.workspaceId))?.status === "paused") return "paused";

          if (trigger === "schedule") await nextScanAfter(tx, connectionId, now);

          const inserted = await tx.query(
            tx.raw.sql`INSERT INTO vendor_scan (id, workspace_id, vendor_id, connection_id, trigger,
              status, found, reopened, fixed, created_at)
            VALUES (${id}, ${connection.workspaceId}, ${connection.vendorId}, ${connectionId},
              ${trigger}, 'queued', 0, 0, 0, ${now.toISOString()}::timestamptz)
            ON CONFLICT (connection_id) WHERE status IN ('queued', 'running', 'importing') DO NOTHING
            RETURNING id`
              .returnsRow({ id: TEXT })
              .build(),
          );

          if ([...inserted].length > 0) {
            await insertScanRun(tx, {
              scanId: id,
              workspaceId: connection.workspaceId,
              vendorId: connection.vendorId,
              trigger,
              startedBy: startedBy ?? null,
              now,
            });

            return { scanId: id, active: false };
          }

          const running = await tx.orm.public.VendorScan.where({ connectionId })
            .where((row) => row.status.in(["queued", "running", "importing"]))
            .select("id")
            .first();

          return running ? { scanId: running.id, active: true } : null;
        });

        if (written.result === "paused") return "paused";

        return written.result ? { ...written.result, txid: written.txid } : null;
      }),

    dueConnections: (now, limit) =>
      storeCall("scans.dueConnections", async () => {
        const rows = await db.transaction((tx) =>
          tx.query(
            tx.raw.sql`SELECT c.id FROM connection c
            WHERE c.status = 'active' AND c.scan_interval_minutes IS NOT NULL
              AND c.next_scan_at <= ${now.toISOString()}::timestamptz
              -- A paused scan check holds its workspace's scans; they stay due (ADR 0057).
              AND NOT EXISTS (
                SELECT 1 FROM workflow w
                 WHERE w.workspace_id = c.workspace_id AND w.preset_key = ${SCAN_CHECK_KEY}
                   AND w.owner_kind = 'system' AND w.status = 'paused')
            ORDER BY c.next_scan_at, c.id LIMIT ${limit}`
              .returnsRow({ id: TEXT })
              .build(),
          ),
        );

        return [...rows].map((row) => row.id);
      }),

    staleQueued: (before) =>
      storeCall("scans.staleQueued", async () =>
        (
          await db.orm.public.VendorScan.where({ status: "queued" })
            .where((row) => row.createdAt.lt(before))
            .select("id")
            .all()
        ).map((row) => row.id),
      ),

    expireLeases: (now) =>
      storeCall("scans.expireLeases", () =>
        db.transaction(async (tx) => {
          const rows = await tx.query(
            tx.raw.sql`SELECT id FROM vendor_scan
            WHERE status IN ('running', 'importing')
              AND leased_until <= ${now.toISOString()}::timestamptz
            ORDER BY id FOR UPDATE SKIP LOCKED`
              .returnsRow({ id: TEXT })
              .build(),
          );

          const ids = [...rows].map((row) => row.id);

          for (const scanId of ids) {
            // oxlint-disable-next-line no-await-in-loop -- a few rows, one after another.
            await failIn(tx, scanId, "lease_expired", "The scan stopped without finishing.", now);
          }

          return ids.length;
        }),
      ),

    claim: (scanId, now, leaseUntil) =>
      storeCall("scans.claim", () =>
        db.transaction(async (tx) => {
          const rows = await tx.query(
            tx.raw.sql`UPDATE vendor_scan SET status = 'running',
              started_at = ${now.toISOString()}::timestamptz,
              leased_until = ${leaseUntil.toISOString()}::timestamptz
            WHERE id = ${scanId} AND status = 'queued'
            RETURNING id, workspace_id, vendor_id, connection_id, started_at`
              .returnsRow({
                id: TEXT,
                workspace_id: TEXT,
                vendor_id: TEXT,
                connection_id: TEXT,
                started_at: TIME,
              })
              .build(),
          );

          const scan = [...rows][0];

          if (!scan) return null;

          await startScanRun(tx, scanId, now);

          const connection = scan.connection_id
            ? await tx.orm.public.Connection.where({ id: scan.connection_id })
                .select("id", "integration", "accountKey")
                .first()
            : null;

          return {
            id: scan.id,
            workspaceId: scan.workspace_id,
            vendorId: scan.vendor_id,
            startedAt: scan.started_at ?? now,
            connection: connection ?? null,
          };
        }),
      ),

    importing: (scanId, leaseUntil) =>
      storeCall("scans.importing", async () => {
        await db.orm.public.VendorScan.where({ id: scanId, status: "running" }).update({
          status: "importing",
          leasedUntil: leaseUntil,
        });
      }),

    complete: (input) => storeCall("scans.complete", () => completeScan(db, hub, input)),

    fail: (scanId, code, error, now) =>
      storeCall("scans.fail", () => db.transaction((tx) => failIn(tx, scanId, code, error, now))),

    connectionLost: ({ scanId, connectionId, code, error, now }) =>
      storeCall("scans.connectionLost", async () => {
        let recorded = false;

        await db.transaction(async (tx) => {
          const rows = await tx.query(
            tx.raw.sql`UPDATE connection SET status = 'needs_reconnect', last_error = ${error},
              updated_at = ${now.toISOString()}::timestamptz
            WHERE id = ${connectionId} AND status = 'active'
            RETURNING workspace_id, vendor_id, integration`
              .returnsRow({ workspace_id: TEXT, vendor_id: TEXT, integration: TEXT })
              .build(),
          );

          const lost = [...rows][0];

          if (lost) {
            await hub.record(tx, {
              workspaceId: lost.workspace_id,
              type: "vendor.connection_lost",
              subjectId: lost.vendor_id,
              payload: { connectionId, integration: lost.integration, code },
              dedupeKey: DEDUPE_KEYS.connectionLost(connectionId, now),
            });
            recorded = true;
          }

          await failIn(tx, scanId, "credentials", error, now);
        });

        if (recorded) hub.wake();
      }),
  };
}
