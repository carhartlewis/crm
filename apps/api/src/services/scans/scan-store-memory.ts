import {
  ACTIVE_SCAN_STATUSES,
  type ConnectionStatus,
  type FindingResolvedBy,
  type FindingStatus,
  type ScanCoverage,
  type ScanErrorCode,
  type ScanStatus,
  type ScanTrigger,
  type Severity,
} from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import type { HubRecordInput } from "../hub/hub-store.ts";
import { type FindingContent, type KnownFinding, planImport } from "./import.ts";
import type { ImportCounts, ScanStore } from "./scan-store.ts";

/**
 * `ScanStore` in memory for tests (spec 14), with the rules of `scan-store-pg.ts`: one active
 * scan per connection, the import through the same planner, and the events it records, deduped
 * by key as `workflow_event` does.
 */

export interface MemoryConnection {
  id: string;
  workspaceId: string;
  vendorId: string;
  integration: string;
  accountKey: string;
  status: ConnectionStatus;
  lastError: string | null;
  scanIntervalMinutes: number | null;
  nextScanAt: Date | null;
  lastScanAt: Date | null;
  updatedAt: Date;
}

export interface MemoryScan {
  id: string;
  workspaceId: string;
  vendorId: string;
  connectionId: string | null;
  trigger: ScanTrigger;
  status: ScanStatus;
  coverage: ScanCoverage | null;
  found: number;
  reopened: number;
  fixed: number;
  leasedUntil: Date | null;
  errorCode: ScanErrorCode | null;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface MemoryFinding extends FindingContent {
  id: string;
  workspaceId: string;
  vendorId: string;
  connectionId: string | null;
  fingerprint: string;
  status: FindingStatus;
  resolvedBy: FindingResolvedBy | null;
  suppressed: boolean;
  verifiedAbsent: boolean;
  verifiedAt: Date | null;
  verifiedScanId: string | null;
  firstFoundAt: Date;
  lastSeenAt: Date;
  lastScanId: string | null;
  severity: Severity;
}

const MINUTE_MS = 60_000;

const active = (scan: MemoryScan) => ACTIVE_SCAN_STATUSES.some((status) => status === scan.status);

export function createMemoryScanStore(newFindingId: () => string) {
  const connections = new Map<string, MemoryConnection>();
  const scans = new Map<string, MemoryScan>();
  const findings = new Map<string, MemoryFinding>();
  const events: HubRecordInput[] = [];
  const keys = new Set<string>();
  /** Workspaces whose scan check is paused (ADR 0057). */
  const paused = new Set<string>();
  let txid = 0;

  const record = (event: HubRecordInput) => {
    const key = event.dedupeKey ? `${event.workspaceId}:${event.dedupeKey}` : null;

    if (key && keys.has(key)) return;

    if (key) keys.add(key);

    events.push(event);
  };

  const later = (connection: MemoryConnection, from: Date) =>
    connection.scanIntervalMinutes === null
      ? null
      : new Date(from.getTime() + connection.scanIntervalMinutes * MINUTE_MS);

  const failScan = (scan: MemoryScan, code: ScanErrorCode, error: string, now: Date) => {
    scan.status = "failed";
    scan.errorCode = code;
    scan.error = error;
    scan.finishedAt = now;
    scan.leasedUntil = null;

    const connection = scan.connectionId ? connections.get(scan.connectionId) : undefined;

    if (connection) connection.nextScanAt = later(connection, now);
  };

  const known = (finding: MemoryFinding): KnownFinding => ({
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

  const store: ScanStore = {
    start: async ({ id, connectionId, trigger, now }) => {
      const connection = connections.get(connectionId);

      if (!connection || connection.scanIntervalMinutes === null || connection.status !== "active")
        return null;

      if (paused.has(connection.workspaceId)) return "paused";

      if (trigger === "schedule") connection.nextScanAt = later(connection, now);

      txid += 1;

      const running = [...scans.values()].find(
        (scan) => scan.connectionId === connectionId && active(scan),
      );

      if (running) return { scanId: running.id, active: true, txid };

      scans.set(id, {
        id,
        workspaceId: connection.workspaceId,
        vendorId: connection.vendorId,
        connectionId,
        trigger,
        status: "queued",
        coverage: null,
        found: 0,
        reopened: 0,
        fixed: 0,
        leasedUntil: null,
        errorCode: null,
        error: null,
        createdAt: now,
        startedAt: null,
        finishedAt: null,
      });

      return { scanId: id, active: false, txid };
    },

    dueConnections: async (now, limit) =>
      [...connections.values()]
        .filter(
          (connection) =>
            connection.status === "active" &&
            !paused.has(connection.workspaceId) &&
            connection.scanIntervalMinutes !== null &&
            connection.nextScanAt !== null &&
            connection.nextScanAt <= now,
        )
        .toSorted((a, b) => (a.nextScanAt?.getTime() ?? 0) - (b.nextScanAt?.getTime() ?? 0))
        .slice(0, limit)
        .map((connection) => connection.id),

    staleQueued: async (before) =>
      [...scans.values()].flatMap((scan) =>
        scan.status === "queued" && scan.createdAt < before ? [scan.id] : [],
      ),

    expireLeases: async (now) => {
      let expired = 0;

      for (const scan of scans.values()) {
        if (
          (scan.status === "running" || scan.status === "importing") &&
          scan.leasedUntil !== null &&
          scan.leasedUntil <= now
        ) {
          failScan(scan, "lease_expired", "The scan stopped without finishing.", now);
          expired += 1;
        }
      }

      return expired;
    },

    claim: async (scanId, now, leaseUntil) => {
      const scan = scans.get(scanId);

      if (!scan || scan.status !== "queued") return null;

      scan.status = "running";
      scan.startedAt = now;
      scan.leasedUntil = leaseUntil;

      const connection = scan.connectionId ? connections.get(scan.connectionId) : undefined;

      return {
        id: scan.id,
        workspaceId: scan.workspaceId,
        vendorId: scan.vendorId,
        startedAt: now,
        connection: connection
          ? {
              id: connection.id,
              integration: connection.integration,
              accountKey: connection.accountKey,
            }
          : null,
      };
    },

    importing: async (scanId, leaseUntil) => {
      const scan = scans.get(scanId);

      if (scan?.status === "running") {
        scan.status = "importing";
        scan.leasedUntil = leaseUntil;
      }
    },

    complete: async ({ scanId, result, provider, scope, now }): Promise<ImportCounts> => {
      const scan = scans.get(scanId);
      const connection = scan?.connectionId ? connections.get(scan.connectionId) : undefined;

      if (!scan || !connection || scan.status !== "importing" || !scan.startedAt) {
        throw new Error("The scan is not importing.");
      }

      const { workspaceId } = scan;
      const rows = [...findings.values()].filter((row) => row.workspaceId === workspaceId);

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
        known: rows.map(known),
        candidates: rows.flatMap((row) =>
          row.provider === provider && scope.accounts.includes(row.accountKey) ? [known(row)] : [],
        ),
      });

      for (const op of plan.ops) {
        switch (op.op) {
          case "insert": {
            const id = newFindingId();

            findings.set(id, {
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
            record({
              workspaceId,
              type: "vendor_finding.found",
              subjectId: id,
              payload: { severity: op.content.severity },
              dedupeKey: DEDUPE_KEYS.scanFinding(scan.id, id, "found"),
            });
            break;
          }

          case "seen": {
            const row = findings.get(op.id);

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
              record({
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
            const row = findings.get(op.id);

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
            const row = findings.get(op.id);

            if (!row) break;

            if (op.resolve) Object.assign(row, { status: "resolved", resolvedBy: "not_found" });

            if (op.verified) {
              Object.assign(row, {
                verifiedAbsent: true,
                verifiedAt: now,
                verifiedScanId: scan.id,
              });
              record({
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
      connection.nextScanAt = later(connection, now);
      record({
        workspaceId,
        type: "vendor_scan.completed",
        subjectId: scan.id,
        payload: { coverage: result.coverage },
        dedupeKey: DEDUPE_KEYS.scanCompleted(scan.id),
      });

      return { found: plan.found, reopened: plan.reopened, fixed: plan.fixed };
    },

    fail: async (scanId, code, error, now) => {
      const scan = scans.get(scanId);

      if (scan && scan.status !== "done" && scan.status !== "failed") {
        failScan(scan, code, error, now);
      }
    },

    connectionLost: async ({ scanId, connectionId, code, error, now }) => {
      const connection = connections.get(connectionId);
      const scan = scans.get(scanId);

      if (connection && connection.status === "active") {
        connection.status = "needs_reconnect";
        connection.lastError = error;
        connection.updatedAt = now;
        record({
          workspaceId: connection.workspaceId,
          type: "vendor.connection_lost",
          subjectId: connection.vendorId,
          payload: { connectionId, integration: connection.integration, code },
          dedupeKey: DEDUPE_KEYS.connectionLost(connectionId, now),
        });
      }

      if (scan && scan.status !== "done" && scan.status !== "failed") {
        failScan(scan, "credentials", error, now);
      }
    },
  };

  return { store, connections, scans, findings, events, paused };
}
