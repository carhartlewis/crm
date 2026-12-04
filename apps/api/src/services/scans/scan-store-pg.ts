import { FINDING_RESOLVED_BY, FINDING_STATUSES, isOneOf, SEVERITIES } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import { DEDUPE_KEYS } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { HubRecorder } from "../compliance/context.ts";
import { type DbTx, transactWithTxid } from "../txid.ts";
import { byFingerprint, type FindingContent, type KnownFinding, planImport } from "./import.ts";
import {
  failScanRun,
  finishScanRun,
  insertScanRun,
  SCAN_CHECK_KEY,
  scanCheckIn,
  startScanRun,
} from "./scan-runs.ts";
import type { ImportCounts, ScanStore } from "./scan-store.ts";

/**
 * `ScanStore` on Postgres. The partial indexes carry the hot reads: `connection_next_scan` for the
 * tick, `vendor_scan_active` for one active scan per connection (an insert that conflicts returns
 * the scan that runs), and `vendor_scan_lease` for ended leases. Events go to the outbox in the
 * transaction that writes their rows.
 */

const TEXT = "pg/text@1";
const TIME = "pg/timestamptz-date@1";

async function nextScanAfter(tx: DbTx, connectionId: string, from: Date) {
  await tx.execute(
    tx.raw.sql`UPDATE connection SET next_scan_at = ${from.toISOString()}::timestamptz
        + make_interval(mins => scan_interval_minutes)
      WHERE id = ${connectionId} AND scan_interval_minutes IS NOT NULL`
      .affectedCount()
      .build(),
  );
}

const severityOf = (value: string) => (isOneOf(SEVERITIES, value) ? value : "medium");

function knownOf(row: {
  readonly id: string;
  readonly fingerprint: string;
  readonly provider: string;
  readonly accountKey: string;
  readonly region: string;
  readonly checkId: string;
  readonly resourceId: string;
  readonly status: string;
  readonly resolvedBy: string | null;
  readonly verifiedAbsent: boolean;
  readonly lastSeenAt: Date;
  readonly lastScanId: string | null;
}): KnownFinding {
  return {
    ...row,
    status: isOneOf(FINDING_STATUSES, row.status) ? row.status : "open",
    resolvedBy:
      row.resolvedBy !== null && isOneOf(FINDING_RESOLVED_BY, row.resolvedBy)
        ? row.resolvedBy
        : null,
  };
}

const KNOWN_COLUMNS = [
  "id",
  "fingerprint",
  "provider",
  "accountKey",
  "region",
  "checkId",
  "resourceId",
  "status",
  "resolvedBy",
  "verifiedAbsent",
  "lastSeenAt",
  "lastScanId",
] as const;

const columnsOf = (content: FindingContent) => ({
  provider: content.provider,
  accountKey: content.accountKey,
  region: content.region,
  checkId: content.checkId,
  checkTitle: content.checkTitle,
  service: content.service,
  resourceId: content.resourceId,
  resourceKind: content.resourceKind,
  severity: content.severity,
  details: content.details,
});

/** Fingerprints per read, so a scan of 20,000 findings reads in pages. */
const PAGE = 1000;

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

export function pgScanStore(db: Db, hub: HubRecorder): ScanStore {
  return {
    start: async ({ id, connectionId, trigger, now, startedBy }) => {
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
    },

    dueConnections: async (now, limit) => {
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
    },

    staleQueued: async (before) =>
      (
        await db.orm.public.VendorScan.where({ status: "queued" })
          .where((row) => row.createdAt.lt(before))
          .select("id")
          .all()
      ).map((row) => row.id),

    expireLeases: async (now) =>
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

    claim: async (scanId, now, leaseUntil) =>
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

    importing: async (scanId, leaseUntil) => {
      await db.orm.public.VendorScan.where({ id: scanId, status: "running" }).update({
        status: "importing",
        leasedUntil: leaseUntil,
      });
    },

    complete: async ({ scanId, result, provider, scope, now }): Promise<ImportCounts> => {
      let recorded = 0;

      const counts = await db.transaction(async (tx) => {
        const locked = await tx.query(
          tx.raw.sql`SELECT id, workspace_id, vendor_id, connection_id, started_at
              FROM vendor_scan WHERE id = ${scanId} AND status = 'importing' FOR UPDATE`
            .returnsRow({
              id: TEXT,
              workspace_id: TEXT,
              vendor_id: TEXT,
              connection_id: TEXT,
              started_at: TIME,
            })
            .build(),
        );

        const scan = [...locked][0];

        if (!scan?.connection_id || !scan.started_at) throw new Error("The scan is not importing.");

        const workspaceId = scan.workspace_id;
        const connectionId = scan.connection_id;

        const connection = await tx.orm.public.Connection.where({ id: connectionId })
          .select("id")
          .first();

        if (!connection) throw new Error("The scan's connection is gone.");

        const fingerprints = [...byFingerprint(provider, result.findings).keys()];
        const known: KnownFinding[] = [];

        for (let start = 0; start < fingerprints.length; start += PAGE) {
          // oxlint-disable-next-line no-await-in-loop -- pages of one read.
          const page = await tx.orm.public.VendorFinding.where({ workspaceId })
            .where((row) => row.fingerprint.in(fingerprints.slice(start, start + PAGE)))
            .select(...KNOWN_COLUMNS)
            .all();

          known.push(...page.map(knownOf));
        }

        const candidates =
          result.coverage === "full"
            ? (
                await tx.orm.public.VendorFinding.where({
                  workspaceId,
                  provider,
                  verifiedAbsent: false,
                })
                  .where((row) => row.accountKey.in([...scope.accounts]))
                  .where((row) => row.status.in(["open", "in_progress", "resolved"]))
                  .select(...KNOWN_COLUMNS)
                  .all()
              ).map(knownOf)
            : [];

        const plan = planImport({
          scan: {
            id: scanId,
            provider,
            accounts: scope.accounts,
            regions: scope.regions,
            startedAt: scan.started_at,
            coverage: result.coverage,
          },
          findings: result.findings,
          passes: result.passes,
          known,
          candidates,
        });

        const event = async (input: Parameters<HubRecorder["record"]>[1]) => {
          await hub.record(tx, input);
          recorded += 1;
        };

        for (const op of plan.ops) {
          switch (op.op) {
            case "insert": {
              const id = createId(ID_PREFIXES.vendor_finding);

              // oxlint-disable-next-line no-await-in-loop -- one finding after another.
              await tx.orm.public.VendorFinding.create({
                ...columnsOf(op.content),
                id,
                workspaceId,
                vendorId: scan.vendor_id,
                connectionId,
                fingerprint: op.fingerprint,
                status: "open",
                suppressed: op.suppressed,
                suppressionReason: op.suppressed ? "informational" : null,
                firstFoundAt: now,
                lastSeenAt: now,
                lastScanId: scanId,
              });
              // oxlint-disable-next-line no-await-in-loop -- as above.
              await event({
                workspaceId,
                type: "vendor_finding.found",
                subjectId: id,
                payload: { severity: op.content.severity },
                dedupeKey: DEDUPE_KEYS.scanFinding(scanId, id, "found"),
              });
              break;
            }

            case "seen":
              // oxlint-disable-next-line no-await-in-loop -- as above.
              await tx.orm.public.VendorFinding.where({ id: op.id }).update({
                ...columnsOf(op.content),
                connectionId,
                lastSeenAt: now,
                lastScanId: scanId,
                verifiedAbsent: false,
                updatedAt: now,
              });

              if (op.reopen) {
                // oxlint-disable-next-line no-await-in-loop -- as above.
                await tx.orm.public.VendorFinding.where({ id: op.id }).update({
                  status: "open",
                  resolvedBy: null,
                });

                // oxlint-disable-next-line no-await-in-loop -- as above.
                await event({
                  workspaceId,
                  type: "vendor_finding.reopened",
                  subjectId: op.id,
                  payload: { severity: op.content.severity },
                  dedupeKey: DEDUPE_KEYS.scanFinding(scanId, op.id, "reopened"),
                });
              }

              break;
            case "seen_closed":
              // oxlint-disable-next-line no-await-in-loop -- as above.
              await tx.orm.public.VendorFinding.where({ id: op.id }).update({
                severity: op.severity,
                connectionId,
                lastSeenAt: now,
                lastScanId: scanId,
                verifiedAbsent: false,
                updatedAt: now,
              });
              break;
            case "missing": {
              // oxlint-disable-next-line no-await-in-loop -- as above.
              await tx.orm.public.VendorFinding.where({ id: op.id }).update({ updatedAt: now });

              if (op.resolve) {
                // oxlint-disable-next-line no-await-in-loop -- as above.
                await tx.orm.public.VendorFinding.where({ id: op.id }).update({
                  status: "resolved",
                  resolvedBy: "not_found",
                });
              }

              if (op.verified) {
                // oxlint-disable-next-line no-await-in-loop -- as above.
                await tx.orm.public.VendorFinding.where({ id: op.id }).update({
                  verifiedAbsent: true,
                  verifiedAt: now,
                  verifiedScanId: scanId,
                });

                // oxlint-disable-next-line no-await-in-loop -- as above.
                const row = await tx.orm.public.VendorFinding.where({ id: op.id })
                  .select("severity")
                  .first();

                // oxlint-disable-next-line no-await-in-loop -- as above.
                await event({
                  workspaceId,
                  type: "vendor_finding.fix_verified",
                  subjectId: op.id,
                  payload: { severity: severityOf(row?.severity ?? "medium") },
                  dedupeKey: DEDUPE_KEYS.scanFinding(scanId, op.id, "fix_verified"),
                });
              }

              break;
            }
          }
        }

        await tx.orm.public.VendorScan.where({ id: scanId }).update({
          status: "done",
          coverage: result.coverage,
          found: plan.found,
          reopened: plan.reopened,
          fixed: plan.fixed,
          finishedAt: now,
          leasedUntil: null,
        });

        await tx.orm.public.Connection.where({ id: connectionId }).update({ lastScanAt: now });
        await nextScanAfter(tx, connectionId, now);

        // Its run of the scan check ends with the scan's summary (ADR 0057).
        await finishScanRun(tx, {
          scanId,
          vendorId: scan.vendor_id,
          connectionId,
          coverage: result.coverage,
          found: plan.found,
          reopened: plan.reopened,
          fixed: plan.fixed,
        });

        await event({
          workspaceId,
          type: "vendor_scan.completed",
          subjectId: scanId,
          payload: { coverage: result.coverage },
          dedupeKey: DEDUPE_KEYS.scanCompleted(scanId),
        });

        return { found: plan.found, reopened: plan.reopened, fixed: plan.fixed };
      });

      if (recorded > 0) hub.wake();

      return counts;
    },

    fail: async (scanId, code, error, now) => {
      await db.transaction((tx) => failIn(tx, scanId, code, error, now));
    },

    connectionLost: async ({ scanId, connectionId, code, error, now }) => {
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
    },
  };
}
