import type { ConnectionLostCode, ScanErrorCode, ScanTrigger } from "@comp/core/compliance";
import type { ScanResult } from "./findings.ts";
import type { ScanScope } from "./import.ts";

/**
 * What the scans read and write (spec 9.1.5, 9.1.6): `vendor_scan`, `vendor_finding` and the
 * scan columns of `connection`. Postgres in the API (`scan-store-pg.ts`), memory in tests
 * (`scan-store-memory.ts`). Each method is one transaction; the events it records exist only if
 * it commits.
 */

export interface ClaimedScan {
  readonly id: string;
  readonly workspaceId: string;
  readonly vendorId: string;
  readonly startedAt: Date;
  /** Null when the connection was removed after the scan was queued. */
  readonly connection: {
    readonly id: string;
    readonly integration: string;
    readonly accountKey: string;
  } | null;
}

export interface StartedScan {
  readonly scanId: string;
  /** True when the connection already had an active scan, which is returned instead. */
  readonly active: boolean;
  readonly txid: number;
}

export interface ImportCounts {
  readonly found: number;
  readonly reopened: number;
  readonly fixed: number;
}

export interface ScanStore {
  /**
   * Queues a scan of a connection, or returns its active scan: one active scan per connection.
   * Null when the connection is gone, cannot scan, or is not active (paused, or waiting for a
   * reconnect: its scans stop until then, spec 9.1.3). `paused` while the workspace's scan check
   * is paused (ADR 0057). A scheduled scan also moves `next_scan_at` one interval on, so the
   * tick picks it once. A new scan inserts its run of the scan check in the same transaction.
   */
  readonly start: (input: {
    readonly id: string;
    readonly connectionId: string;
    readonly trigger: ScanTrigger;
    readonly now: Date;
    /** The member who pressed Scan now; the run of the scan check names them. */
    readonly startedBy?: string | null;
  }) => Promise<StartedScan | "paused" | null>;
  /** Active connections with a scan interval whose `next_scan_at` has come, oldest first. */
  readonly dueConnections: (now: Date, limit: number) => Promise<readonly string[]>;
  /** Scans still `queued` since before `before`: their job may have been lost. */
  readonly staleQueued: (before: Date) => Promise<readonly string[]>;
  /** Fails running or importing scans whose lease ended (`lease_expired`). */
  readonly expireLeases: (now: Date) => Promise<number>;
  /** `queued` → `running` under a lease; null when the scan is not queued. */
  readonly claim: (scanId: string, now: Date, leaseUntil: Date) => Promise<ClaimedScan | null>;
  /** `running` → `importing` under a new lease. */
  readonly importing: (scanId: string, leaseUntil: Date) => Promise<void>;
  /**
   * The import (9.1.6) in one transaction: findings, their events, the scan `done` with its
   * coverage and counts, the connection's `last_scan_at` and `next_scan_at`, and
   * `vendor_scan.completed`.
   */
  readonly complete: (input: {
    readonly scanId: string;
    readonly result: ScanResult;
    /** The scanner provider, and the accounts and regions the scan covered. */
    readonly provider: string;
    readonly scope: ScanScope;
    readonly now: Date;
  }) => Promise<ImportCounts>;
  /** The scan `failed` with a fixed code; the next scan comes one interval from now. */
  readonly fail: (scanId: string, code: ScanErrorCode, error: string, now: Date) => Promise<void>;
  /**
   * A credential failure (9.1.3): the connection `needs_reconnect` with `last_error`, one
   * `vendor.connection_lost`, and the scan failed with `credentials`.
   */
  readonly connectionLost: (input: {
    readonly scanId: string;
    readonly connectionId: string;
    readonly code: ConnectionLostCode;
    readonly error: string;
    readonly now: Date;
  }) => Promise<void>;
}

/** A text cut to the 300 characters `error` and `last_error` hold. */
export const errorText = (text: string) => (text.length <= 300 ? text : `${text.slice(0, 299)}…`);
