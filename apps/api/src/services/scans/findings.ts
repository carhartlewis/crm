import { createHash } from "node:crypto";
import type { ScanCoverage, Severity } from "@comp/core/compliance";
import { Option, Schema } from "effect";
import { MAX_FINDING_TEXT, MAX_REFERENCES } from "./prowler.ts";

/**
 * A scan's output as the sandbox converter writes it, and what the import derives from it (spec
 * 9.1.6), ported from comp-neo's `packages/security/src/cloud-scan/findings.ts`: failed findings
 * (one JSON object per line, decoded strictly), the identities of explicit PASS results, the
 * fingerprint of an issue across scans, and the scan's coverage.
 */

/** What a runner reads out of the sandbox after the scan. Text only; never credentials. */
export interface RawScanOutput {
  /** The scanner's exit code, from the `exit` file. */
  readonly exitCode: number;
  /** Whether the runner wrote the coverage file: every planned check reported. */
  readonly coverageComplete: boolean;
  /** `findings.ndjson`. */
  readonly findings: string;
  /** `passes.ndjson`: one `[check, account, region, resource]` array per line. */
  readonly passes: string;
  /** `summary.json`. */
  readonly summary: string;
}

export interface ScanFinding {
  readonly checkId: string;
  readonly service: string;
  readonly severity: Severity;
  readonly title: string;
  readonly statusDetail: string;
  readonly description: string;
  readonly risk: string;
  readonly remediation: string;
  readonly references: readonly string[];
  readonly accountId: string;
  readonly region: string;
  readonly resourceUid: string;
  readonly resourceName: string;
  readonly resourceType: string;
  /** The resource uid, else its name, else `check:account:region`. */
  readonly resourceId: string;
}

export interface ScanResult {
  /** `full` only when every planned check reported and nothing was cut: only it verifies fixes. */
  readonly coverage: ScanCoverage;
  readonly findings: readonly ScanFinding[];
  /** Keys of explicit PASS results (`passKey`). */
  readonly passes: ReadonlySet<string>;
  /** The accounts (projects, subscriptions, tenants, organizations) its findings and passes name. */
  readonly accounts: ReadonlySet<string>;
}

/** Why a scan's output cannot be imported. */
export class ScanOutputInvalid extends Error {
  override readonly name = "ScanOutputInvalid";
}

const Text = Schema.String.check(Schema.isMaxLength(MAX_FINDING_TEXT));

const FindingLine = Schema.Struct({
  check_id: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_]{0,127}$/)),
  service: Schema.String.check(Schema.isMaxLength(64)),
  severity: Schema.String.check(Schema.isMaxLength(32)),
  title: Text,
  status_detail: Text,
  description: Text,
  risk: Text,
  remediation: Text,
  references: Schema.Array(Text.check(Schema.isPattern(/^https:\/\/\S+$/))).check(
    Schema.isMaxLength(MAX_REFERENCES),
  ),
  account_id: Schema.String.check(Schema.isMaxLength(64)),
  region: Schema.String.check(Schema.isMaxLength(64)),
  resource_uid: Text,
  resource_name: Text,
  resource_type: Schema.String.check(Schema.isMaxLength(256)),
});

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(FindingLine));

const PassLine = Schema.Tuple([Schema.String, Schema.String, Schema.String, Schema.String]);

const decodePass = Schema.decodeUnknownOption(Schema.fromJsonString(PassLine));

const Summary = Schema.Struct({
  failed: Schema.Int,
  passed: Schema.Int,
  truncated: Schema.Boolean,
  passesTruncated: Schema.Boolean,
  readable: Schema.Boolean,
});

const decodeSummary = Schema.decodeUnknownOption(Schema.fromJsonString(Summary));

/** Any scanner severity spelling; unknown values are `info`. */
export function normalizeSeverity(value: string): Severity {
  switch (value.trim().toLowerCase()) {
    case "critical":
      return "critical";
    case "high":
      return "high";
    case "medium":
      return "medium";
    case "low":
      return "low";
    default:
      return "info";
  }
}

const MAX_LINE = 64 * 1024;

/** One converter line, or null when it is not exactly that shape. */
export function parseFindingLine(line: string): ScanFinding | null {
  if (line.length > MAX_LINE) return null;

  const row = Option.getOrNull(decodeLine(line, { onExcessProperty: "error" }));

  if (!row) return null;

  return {
    checkId: row.check_id,
    service: row.service,
    severity: normalizeSeverity(row.severity),
    title: row.title,
    statusDetail: row.status_detail,
    description: row.description,
    risk: row.risk,
    remediation: row.remediation,
    references: row.references,
    accountId: row.account_id,
    region: row.region,
    resourceUid: row.resource_uid,
    resourceName: row.resource_name,
    resourceType: row.resource_type,
    resourceId:
      row.resource_uid.trim() ||
      row.resource_name.trim() ||
      `${row.check_id}:${row.account_id}:${row.region}`,
  };
}

/** The region a finding is stored under: an empty region is `global`. */
export const regionOf = (region: string) => region.trim() || "global";

/**
 * The issue's identity across scans: SHA-256 of provider, account, region (or `global`), check and
 * resource, each trimmed.
 */
export function findingFingerprint(parts: {
  readonly provider: string;
  readonly accountId: string;
  readonly region: string;
  readonly checkId: string;
  readonly resourceId: string;
}): string {
  return createHash("sha256")
    .update(
      [
        parts.provider.trim(),
        parts.accountId.trim(),
        regionOf(parts.region),
        parts.checkId.trim(),
        parts.resourceId.trim(),
      ].join("|"),
    )
    .digest("hex");
}

/** The key of an explicit PASS for one check, account, region and resource. */
export const passKey = (parts: {
  readonly checkId: string;
  readonly accountId: string;
  readonly region: string;
  readonly resourceId: string;
}) => JSON.stringify([parts.checkId, parts.accountId, regionOf(parts.region), parts.resourceId]);

const lines = (text: string) => text.split("\n").filter((line) => line.trim() !== "");

/**
 * The import's view of a scan's output. Lines that do not decode are dropped; a summary that does
 * not decode, or a scanner that failed with nothing to read, refuses the output. A scan is `full`
 * only with the coverage file, a clean exit, a readable output and nothing cut.
 * @throws ScanOutputInvalid
 */
export function parseScanOutput(raw: RawScanOutput): ScanResult {
  const summary = Option.getOrNull(decodeSummary(raw.summary));

  if (!summary) throw new ScanOutputInvalid("The scan wrote no readable summary.");

  const findings = lines(raw.findings).flatMap((line) => {
    const finding = parseFindingLine(line);

    return finding ? [finding] : [];
  });

  const accounts = new Set(findings.map((finding) => finding.accountId.trim()));

  const passes = new Set(
    lines(raw.passes).flatMap((line) => {
      const pass = Option.getOrNull(decodePass(line));

      if (!pass) return [];

      const [checkId, accountId, region, resourceId] = pass;

      accounts.add(accountId.trim());

      return [passKey({ checkId, accountId, region, resourceId })];
    }),
  );

  const full =
    raw.coverageComplete &&
    raw.exitCode === 0 &&
    summary.readable &&
    !summary.truncated &&
    !summary.passesTruncated;

  return { coverage: full ? "full" : "partial", findings, passes, accounts };
}
