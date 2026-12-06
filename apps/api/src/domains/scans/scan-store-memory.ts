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
import { NoActiveWorkspace } from "@comp/core/api";
import { DEDUPE_KEYS } from "@comp/core/events";
import { Effect } from "effect";
import { StoreError } from "../../platform/failures.ts";
import type { HubRecordInput } from "../hub/hub-store.ts";
import type { FindingContent } from "./import.ts";
import { importScan, type MemoryScanState } from "./scan-import-memory.ts";
import type { ScanStoreService } from "./scan-store.ts";

/**
 * `ScanStore` in memory for tests (spec 14), with the rules of `scan-store-pg.ts`: one active
 * scan per connection, the import through the same planner, and the events it records, deduped
 * by key as `workflow_event` does. It counts the hub wakes the Postgres store would make.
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
  /** Set for a personal connection. */
  userId?: string | null;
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
  /** Members as `workspaceId:userId`, for Scan now's check. */
  const members = new Set<string>();
  let txid = 0;
  let wakes = 0;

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

  const state: MemoryScanState = { connections, scans, findings, record, later, newFindingId };

  const store: ScanStoreService = {
    scanNowConnection: (actor, connectionId) =>
      Effect.suspend(() => {
        const workspaceId = actor.activeWorkspaceId;

        if (!workspaceId || !members.has(`${workspaceId}:${actor.userId}`)) {
          return Effect.fail(new NoActiveWorkspace({ message: "Choose a workspace first." }));
        }

        const connection = connections.get(connectionId);

        return Effect.succeed(
          connection?.workspaceId === workspaceId
            ? {
                userId: connection.userId ?? null,
                scanIntervalMinutes: connection.scanIntervalMinutes,
                status: connection.status,
              }
            : null,
        );
      }),

    start: ({ id, connectionId, trigger, now }) =>
      Effect.sync(() => {
        const connection = connections.get(connectionId);

        if (
          !connection ||
          connection.scanIntervalMinutes === null ||
          connection.status !== "active"
        )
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
      }),

    dueConnections: (now, limit) =>
      Effect.sync(() =>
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
      ),

    staleQueued: (before) =>
      Effect.sync(() =>
        [...scans.values()].flatMap((scan) =>
          scan.status === "queued" && scan.createdAt < before ? [scan.id] : [],
        ),
      ),

    expireLeases: (now) =>
      Effect.sync(() => {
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
      }),

    claim: (scanId, now, leaseUntil) =>
      Effect.sync(() => {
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
      }),

    importing: (scanId, leaseUntil) =>
      Effect.sync(() => {
        const scan = scans.get(scanId);

        if (scan?.status === "running") {
          scan.status = "importing";
          scan.leasedUntil = leaseUntil;
        }
      }),

    complete: (input) =>
      Effect.suspend(() => {
        const counts = importScan(state, input);

        return counts
          ? Effect.sync(() => {
              wakes += 1;

              return counts;
            })
          : Effect.fail(
              new StoreError({
                operation: "scans.complete",
                cause: new Error("The scan is not importing."),
              }),
            );
      }),

    fail: (scanId, code, error, now) =>
      Effect.sync(() => {
        const scan = scans.get(scanId);

        if (scan && scan.status !== "done" && scan.status !== "failed") {
          failScan(scan, code, error, now);
        }
      }),

    connectionLost: ({ scanId, connectionId, code, error, now }) =>
      Effect.sync(() => {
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
          wakes += 1;
        }

        if (scan && scan.status !== "done" && scan.status !== "failed") {
          failScan(scan, "credentials", error, now);
        }
      }),
  };

  return {
    store,
    connections,
    scans,
    findings,
    events,
    paused,
    members,
    /** How often the store woke the hub after a write that recorded events. */
    wakes: () => wakes,
  };
}
