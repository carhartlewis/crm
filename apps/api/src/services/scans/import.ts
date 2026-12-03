import type {
  FindingResolvedBy,
  FindingStatus,
  ScanCoverage,
  Severity,
} from "@comp/core/compliance";
import { findingFingerprint, passKey, regionOf, type ScanFinding } from "./findings.ts";

/**
 * The scan import as a pure planner (spec 9.1.6), ported from comp-neo's
 * `apps/trigger/src/cloud-scans/scan-import.ts`. The store reads the rows it names and applies the
 * plan in one transaction with its events.
 *
 * - A new fingerprint opens a finding (`vendor_finding.found`); an `info` one is suppressed.
 * - A finding a person or a fix closed (`resolved`, `false_positive`, `wont_fix`, not by
 *   `not_found`) is closed for good: a scan only records that it saw it again.
 * - A finding a scan closed (`resolved_by = not_found`) that a scan finds again reopens
 *   (`vendor_finding.reopened`).
 * - Only a `full` scan resolves findings it no longer sees, and it verifies a fix
 *   (`vendor_finding.fix_verified`) only when the finding was last seen before the scan started
 *   and the scan saw an explicit PASS for the same check, account, region and resource.
 */

/** A finding row as the import reads it. */
export interface KnownFinding {
  readonly id: string;
  readonly fingerprint: string;
  readonly provider: string;
  readonly accountKey: string;
  readonly region: string;
  readonly checkId: string;
  readonly resourceId: string;
  readonly status: FindingStatus;
  readonly resolvedBy: FindingResolvedBy | null;
  readonly verifiedAbsent: boolean;
  readonly lastSeenAt: Date;
  readonly lastScanId: string | null;
}

/**
 * What a scan covered: the accounts, and the regions (`global` findings count for every scan).
 * An AWS scan covers its account in the regions it scanned. Another provider's scan covers every
 * project, subscription or organization its credential reads, in every region: its accounts are
 * the connection's and the ones its output names, so a project it no longer reads keeps its
 * findings.
 */
export interface ScanScope {
  readonly accounts: readonly string[];
  /** Null: every region. */
  readonly regions: readonly string[] | null;
}

export interface ImportScan extends ScanScope {
  readonly id: string;
  readonly provider: string;
  readonly startedAt: Date;
  readonly coverage: ScanCoverage;
}

/** The scope of a scan of one connection (`accountKey`) with its result's accounts. */
export function scanScope(
  target: { readonly provider: string; readonly regions?: readonly string[] },
  accountKey: string,
  seen: ReadonlySet<string>,
): ScanScope {
  if (target.provider === "aws") return { accounts: [accountKey], regions: target.regions ?? [] };

  return { accounts: [...new Set([accountKey, ...seen])].toSorted(), regions: null };
}

/** What a finding's row holds from its newest sighting. */
export interface FindingContent {
  readonly provider: string;
  readonly accountKey: string;
  readonly region: string;
  readonly checkId: string;
  readonly checkTitle: string;
  readonly service: string | null;
  readonly resourceId: string;
  readonly resourceKind: string | null;
  readonly severity: Severity;
  /** The Prowler result; never synced. */
  readonly details: {
    readonly title: string;
    readonly statusDetail: string;
    readonly description: string;
    readonly risk: string;
    readonly remediation: string;
    readonly references: readonly string[];
    readonly resourceUid: string;
    readonly resourceName: string;
  };
}

export type ImportOp =
  /** A new finding, `open`; an `info` one imports suppressed. */
  | {
      readonly op: "insert";
      readonly fingerprint: string;
      readonly content: FindingContent;
      readonly suppressed: boolean;
    }
  /** Seen again: content, `last_seen_at`, `last_scan_id`; reopens a finding a scan closed. */
  | {
      readonly op: "seen";
      readonly id: string;
      readonly content: FindingContent;
      readonly reopen: boolean;
    }
  /** Seen again, closed for good: only `last_seen_at`, `last_scan_id` and the severity. */
  | { readonly op: "seen_closed"; readonly id: string; readonly severity: Severity }
  /** Missing from a full scan: resolved by `not_found`, verified only with an explicit PASS. */
  | {
      readonly op: "missing";
      readonly id: string;
      /** False for a finding a person already closed: only its verification changes. */
      readonly resolve: boolean;
      readonly verified: boolean;
    };

export interface ImportPlan {
  readonly ops: readonly ImportOp[];
  readonly found: number;
  readonly reopened: number;
  readonly fixed: number;
}

const TITLE_MAX = 300;

const CLOSED_FOR_GOOD: ReadonlySet<FindingStatus> = new Set([
  "resolved",
  "false_positive",
  "wont_fix",
]);

/** The row content of a finding from its newest sighting. */
export function contentOf(provider: string, finding: ScanFinding): FindingContent {
  return {
    provider,
    accountKey: finding.accountId,
    region: regionOf(finding.region),
    checkId: finding.checkId,
    checkTitle: (finding.title || finding.checkId.replaceAll("_", " ")).slice(0, TITLE_MAX),
    service: finding.service || null,
    resourceId: finding.resourceId,
    resourceKind: finding.resourceType || null,
    severity: finding.severity,
    details: {
      title: finding.title,
      statusDetail: finding.statusDetail,
      description: finding.description,
      risk: finding.risk,
      remediation: finding.remediation,
      references: finding.references,
      resourceUid: finding.resourceUid,
      resourceName: finding.resourceName,
    },
  };
}

/** The fingerprints of a scan's findings, the newest sighting of each. */
export function byFingerprint(provider: string, findings: readonly ScanFinding[]) {
  const map = new Map<string, ScanFinding>();

  for (const finding of findings) {
    map.set(
      findingFingerprint({
        provider,
        accountId: finding.accountId,
        region: finding.region,
        checkId: finding.checkId,
        resourceId: finding.resourceId,
      }),
      finding,
    );
  }

  return map;
}

/** IAM resources are account-global, whatever region label a scan stored for them. */
const isGlobalResource = (finding: Pick<KnownFinding, "checkId" | "region">) =>
  finding.region === "global" || finding.checkId.startsWith("iam_");

/** Whether a finding is in the scope a scan covered: an account and a region it scanned. */
export function inScanScope(scan: ImportScan, finding: KnownFinding) {
  return (
    finding.provider === scan.provider &&
    scan.accounts.includes(finding.accountKey) &&
    (scan.regions === null || isGlobalResource(finding) || scan.regions.includes(finding.region))
  );
}

/**
 * The plan of one import. `known` holds the workspace's findings of the scan's fingerprints;
 * `candidates` its unverified findings of the scan's accounts that a full scan could resolve.
 */
export function planImport(input: {
  readonly scan: ImportScan;
  readonly findings: readonly ScanFinding[];
  readonly passes: ReadonlySet<string>;
  readonly known: readonly KnownFinding[];
  readonly candidates: readonly KnownFinding[];
}): ImportPlan {
  const { scan } = input;
  const seen = byFingerprint(scan.provider, input.findings);
  const known = new Map(input.known.map((row) => [row.fingerprint, row]));
  const ops: ImportOp[] = [];
  let found = 0;
  let reopened = 0;
  let fixed = 0;

  for (const [fingerprint, finding] of seen) {
    const content = contentOf(scan.provider, finding);
    const row = known.get(fingerprint);

    if (!row) {
      ops.push({ op: "insert", fingerprint, content, suppressed: content.severity === "info" });
      found += 1;
      continue;
    }

    const closedForGood = CLOSED_FOR_GOOD.has(row.status) && row.resolvedBy !== "not_found";

    if (closedForGood) {
      ops.push({ op: "seen_closed", id: row.id, severity: content.severity });
      continue;
    }

    const reopen = row.status === "resolved";

    ops.push({ op: "seen", id: row.id, content, reopen });

    if (reopen) reopened += 1;
  }

  if (scan.coverage === "full") {
    for (const row of input.candidates) {
      if (
        seen.has(row.fingerprint) ||
        row.lastScanId === scan.id ||
        row.verifiedAbsent ||
        !inScanScope(scan, row)
      ) {
        continue;
      }

      const open = row.status === "open" || row.status === "in_progress";

      // A person's close stays as it is until a scan proves the fix.
      if (!open && row.status !== "resolved") continue;

      const verified =
        row.lastSeenAt.getTime() < scan.startedAt.getTime() &&
        input.passes.has(
          passKey({
            checkId: row.checkId,
            accountId: row.accountKey,
            region: row.region,
            resourceId: row.resourceId,
          }),
        );

      if (!open && !verified) continue;

      ops.push({ op: "missing", id: row.id, resolve: open, verified });

      if (verified) fixed += 1;
    }
  }

  return { ops, found, reopened, fixed };
}
