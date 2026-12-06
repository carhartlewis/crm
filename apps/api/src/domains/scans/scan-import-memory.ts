import type { HubRecordInput } from "../hub/hub-store.ts";
import type { ScanResult } from "./findings.ts";
import { type KnownFinding, planImport, type ScanScope } from "./import.ts";
import type { ImportCounts } from "./scan-store.ts";
import type { MemoryConnection, MemoryFinding, MemoryScan } from "./scan-store-memory.ts";
import { DEDUPE_KEYS } from "@comp/core/events";

/**
 * The import of `scan-store-memory.ts` (spec 9.1.6), with the rules of `scan-import-pg.ts`:
 * the same planner, the same events, and the scan `done` with the connection's next scan.
 */

export interface MemoryScanState {
  readonly connections: Map<string, MemoryConnection>;
  readonly scans: Map<string, MemoryScan>;
  readonly findings: Map<string, MemoryFinding>;
  readonly record: (event: HubRecordInput) => void;
  readonly later: (connection: MemoryConnection, from: Date) => Date | null;
  readonly newFindingId: () => string;
}

export const knownOf = (finding: MemoryFinding): KnownFinding => ({
  id: finding.id,
  fingerprint: finding.fingerprint,
  provider: finding.provider,
  accountKey: finding.accountKey,
  region: finding.region,
  checkId: finding.checkId,
  resourceId: finding.resourceId,
  status: finding.status,
  resolvedBy: finding.resolvedBy,
  verifiedAbsent: finding.verifiedAbsent,
  lastSeenAt: finding.lastSeenAt,
  lastScanId: finding.lastScanId,
});

/** The import in memory; null when the scan is not importing. */
export function importScan(
  state: MemoryScanState,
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
): ImportCounts | null {
  const scan = state.scans.get(scanId);
  const connection = scan?.connectionId ? state.connections.get(scan.connectionId) : undefined;

  if (!scan || !connection || scan.status !== "importing" || !scan.startedAt) return null;

  const { workspaceId } = scan;
  const rows = [...state.findings.values()].filter((row) => row.workspaceId === workspaceId);

  const plan = planImport({
    scan: {
      id: scan.id,
      provider,
      accounts: scope.accounts,
      regions: scope.regions,
      startedAt: scan.startedAt,
      coverage: result.coverage,
    },
    findings: result.findings,
    passes: result.passes,
    known: rows.map(knownOf),
    candidates: rows.flatMap((row) =>
      row.provider === provider && scope.accounts.includes(row.accountKey) ? [knownOf(row)] : [],
    ),
  });

  for (const op of plan.ops) {
    switch (op.op) {
      case "insert": {
        const id = state.newFindingId();

        state.findings.set(id, {
          ...op.content,
          id,
          workspaceId,
          vendorId: scan.vendorId,
          connectionId: connection.id,
          fingerprint: op.fingerprint,
          status: "open",
          resolvedBy: null,
          suppressed: op.suppressed,
          verifiedAbsent: false,
          verifiedAt: null,
          verifiedScanId: null,
          firstFoundAt: now,
          lastSeenAt: now,
          lastScanId: scan.id,
        });
        state.record({
          workspaceId,
          type: "vendor_finding.found",
          subjectId: id,
          payload: { severity: op.content.severity },
          dedupeKey: DEDUPE_KEYS.scanFinding(scan.id, id, "found"),
        });
        break;
      }

      case "seen": {
        const row = state.findings.get(op.id);

        if (!row) break;

        Object.assign(row, op.content, {
          connectionId: connection.id,
          lastSeenAt: now,
          lastScanId: scan.id,
          verifiedAbsent: false,
        });

        if (op.reopen) {
          row.status = "open";
          row.resolvedBy = null;
          state.record({
            workspaceId,
            type: "vendor_finding.reopened",
            subjectId: row.id,
            payload: { severity: row.severity },
            dedupeKey: DEDUPE_KEYS.scanFinding(scan.id, row.id, "reopened"),
          });
        }

        break;
      }

      case "seen_closed": {
        const row = state.findings.get(op.id);

        if (row) {
          Object.assign(row, {
            severity: op.severity,
            lastSeenAt: now,
            lastScanId: scan.id,
            verifiedAbsent: false,
          });
        }

        break;
      }

      case "missing": {
        const row = state.findings.get(op.id);

        if (!row) break;

        if (op.resolve) Object.assign(row, { status: "resolved", resolvedBy: "not_found" });

        if (op.verified) {
          Object.assign(row, {
            verifiedAbsent: true,
            verifiedAt: now,
            verifiedScanId: scan.id,
          });
          state.record({
            workspaceId,
            type: "vendor_finding.fix_verified",
            subjectId: row.id,
            payload: { severity: row.severity },
            dedupeKey: DEDUPE_KEYS.scanFinding(scan.id, row.id, "fix_verified"),
          });
        }

        break;
      }
    }
  }

  Object.assign(scan, {
    status: "done",
    coverage: result.coverage,
    found: plan.found,
    reopened: plan.reopened,
    fixed: plan.fixed,
    finishedAt: now,
    leasedUntil: null,
  });
  connection.lastScanAt = now;
  connection.nextScanAt = state.later(connection, now);
  state.record({
    workspaceId,
    type: "vendor_scan.completed",
    subjectId: scan.id,
    payload: { coverage: result.coverage },
    dedupeKey: DEDUPE_KEYS.scanCompleted(scan.id),
  });

  return { found: plan.found, reopened: plan.reopened, fixed: plan.fixed };
}
