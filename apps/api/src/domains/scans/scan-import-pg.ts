import { FINDING_RESOLVED_BY, FINDING_STATUSES, isOneOf, SEVERITIES } from "@comp/core/compliance";
import type { Db } from "@comp/core/db";
import { DEDUPE_KEYS } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { HubRecorder } from "../hub/hub-recorder-adapter.ts";
import type { ScanResult } from "./findings.ts";
import {
  byFingerprint,
  type FindingContent,
  type KnownFinding,
  planImport,
  type ScanScope,
} from "./import.ts";
import type { DbTx } from "../../platform/txid.ts";
import { finishScanRun } from "./scan-runs-pg.ts";
import type { ImportCounts } from "./scan-store.ts";

/**
 * The import of one scan (spec 9.1.6) on Postgres, in one transaction: findings and their events,
 * the scan `done` with its coverage and counts, the connection's next scan, its run of the scan
 * check, and `vendor_scan.completed`. The hub wakes after the commit.
 */

const TEXT = "pg/text@1";
const TIME = "pg/timestamptz-date@1";

/** Moves a connection's next scan to one interval after `from`. */
export async function nextScanAfter(tx: DbTx, connectionId: string, from: Date) {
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

export async function completeScan(
  db: Db,
  hub: HubRecorder,
  {
    scanId,
    result,
    provider,
    scope,
    now,
  }: {
    readonly scanId: string;
    readonly result: ScanResult;
    readonly provider: string;
    readonly scope: ScanScope;
    readonly now: Date;
  },
): Promise<ImportCounts> {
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
}
