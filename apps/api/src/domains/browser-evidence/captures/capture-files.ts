import { Option, Schema } from "effect";
import { sha256Hex, type StoredFile } from "../../compliance/files.ts";
import { timestampFacts } from "./rfc3161.ts";

/**
 * The files of an evidence capture (ADR 0058, spec 4) and the pure checks over them: where each
 * part is stored, what the record says about it, whether its bytes still match, and the README
 * of an audit package.
 */

/** The files of a capture, as members download them. */
export const CAPTURE_PARTS = ["original", "stamped", "manifest", "timestamp"] as const;

export type CapturePart = (typeof CAPTURE_PARTS)[number];

export const FILE_NAMES: Record<CapturePart, string> = {
  original: "original.png",
  stamped: "stamped.pdf",
  manifest: "manifest.json",
  timestamp: "timestamp.tsr",
};

export const CONTENT_TYPES: Record<CapturePart, string> = {
  original: "image/png",
  stamped: "application/pdf",
  manifest: "application/json",
  timestamp: "application/timestamp-reply",
};

/** `workspaces/<workspaceId>/evidence/captures/<captureId>/<file>`. */
export const captureKey = (workspaceId: string, captureId: string, part: CapturePart) =>
  `workspaces/${workspaceId}/evidence/captures/${captureId}/${FILE_NAMES[part]}`;

/** A stored file with the name it downloads as. */
export interface NamedFile extends StoredFile {
  readonly filename: string;
}

/** A capture as `evidence_capture` keeps it. */
export interface CaptureRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly evidenceId: string | null;
  readonly originKind: string;
  readonly originId: string | null;
  readonly actorUserId: string | null;
  readonly url: string;
  readonly title: string;
  readonly capturedAt: Date;
  readonly receivedAt: Date;
  readonly sha256: string;
  readonly stampedSha256: string;
  readonly manifestSha256: string;
  readonly fileKey: string;
  readonly stampedKey: string;
  readonly timestampKey: string | null;
  readonly timestampAt: Date | null;
  readonly tsaUrl: string | null;
}

export interface CaptureDetail {
  readonly id: string;
  readonly evidence_id: string | null;
  readonly origin_kind: string;
  readonly origin_id: string | null;
  readonly actor_user_id: string | null;
  readonly url: string;
  readonly title: string;
  readonly captured_at: string;
  readonly received_at: string;
  readonly sha256: string;
  readonly stamped_sha256: string;
  readonly manifest_sha256: string;
  readonly timestamped: boolean;
  readonly timestamp_at: string | null;
  readonly tsa_url: string | null;
}

export type CaptureCheckStatus = "pass" | "fail" | "missing";

export interface CaptureCheck {
  readonly check: CapturePart;
  readonly status: CaptureCheckStatus;
  readonly detail: string;
}

export interface CaptureVerification {
  /** True when no check failed; a missing timestamp is not a failure. */
  readonly ok: boolean;
  readonly verified_at: string;
  readonly checks: readonly CaptureCheck[];
}

/** The README of an audit package. */
export function auditReadme(detail: CaptureDetail, timestamped: boolean) {
  return [
    `Comp AI evidence capture ${detail.id}`,
    "",
    `Page: ${detail.url}`,
    `Title: ${detail.title}`,
    `Captured: ${detail.captured_at} (the browser's clock, UTC)`,
    `Received: ${detail.received_at} (Comp AI's clock, UTC)`,
    "",
    "Files",
    "  original.png   the screenshot exactly as the browser made it",
    "  stamped.pdf    the screenshot with its stamp, as attached to the proof",
    "  manifest.json  what the capture is: page, times, actor and both file hashes",
    timestamped
      ? "  timestamp.tsr  an RFC 3161 timestamp over manifest.json"
      : "  (no timestamp.tsr: no timestamp authority answered for this capture)",
    "",
    "Check the files",
    "  shasum -a 256 original.png stamped.pdf manifest.json",
    `  original.png   ${detail.sha256}`,
    `  stamped.pdf    ${detail.stamped_sha256}`,
    `  manifest.json  ${detail.manifest_sha256}`,
    "  The original and stamped hashes are also inside manifest.json.",
    ...(timestamped
      ? [
          "",
          "Check the timestamp (tsa.pem is the authority's CA certificate chain)",
          "  openssl ts -reply -in timestamp.tsr -text",
          "  openssl ts -verify -data manifest.json -in timestamp.tsr -CAfile tsa.pem",
          detail.tsa_url ? `  Authority: ${detail.tsa_url}` : "",
        ]
      : []),
    "",
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}

export const detailOf = (row: CaptureRow): CaptureDetail => ({
  id: row.id,
  evidence_id: row.evidenceId,
  origin_kind: row.originKind,
  origin_id: row.originId,
  actor_user_id: row.actorUserId,
  url: row.url,
  title: row.title,
  captured_at: row.capturedAt.toISOString(),
  received_at: row.receivedAt.toISOString(),
  sha256: row.sha256,
  stamped_sha256: row.stampedSha256,
  manifest_sha256: row.manifestSha256,
  timestamped: row.timestampKey !== null,
  timestamp_at: row.timestampAt?.toISOString() ?? null,
  tsa_url: row.tsaUrl,
});

/** Where a part of a capture is stored; null for a timestamp that never came. */
export function keyOf(row: CaptureRow, part: CapturePart) {
  switch (part) {
    case "original":
      return row.fileKey;
    case "stamped":
      return row.stampedKey;
    case "timestamp":
      return row.timestampKey;
    case "manifest":
      return captureKey(row.workspaceId, row.id, "manifest");
  }
}

/** A file's SHA-256 against every hash the record keeps for it. */
function fileCheck(
  check: CapturePart,
  file: StoredFile | null,
  expected: readonly (string | undefined)[],
): CaptureCheck {
  if (!file) return { check, status: "fail", detail: "The file is missing." };

  const actual = sha256Hex(file.bytes);

  return expected.every((hash) => hash === actual)
    ? { check, status: "pass", detail: `SHA-256 ${actual}` }
    : { check, status: "fail", detail: `SHA-256 ${actual} does not match the record.` };
}

/** The two file hashes a stored manifest names. */
const ManifestHashes = Schema.Struct({
  sha256: Schema.Struct({ original: Schema.String, stamped: Schema.String }),
});

const decodeManifestHashes = Schema.decodeUnknownOption(Schema.fromJsonString(ManifestHashes));

/** The timestamp token against the manifest hash the record keeps. */
function timestampCheck(row: CaptureRow, token: StoredFile | null): CaptureCheck {
  if (!row.timestampKey)
    return { check: "timestamp", status: "missing", detail: "No timestamp authority answered." };

  if (!token) return { check: "timestamp", status: "fail", detail: "The token is missing." };

  const facts = timestampFacts(token.bytes);

  if (!facts) return { check: "timestamp", status: "fail", detail: "The token cannot be read." };

  const covered = Buffer.from(facts.digest).toString("hex");

  return covered === row.manifestSha256
    ? {
        check: "timestamp",
        status: "pass",
        detail: `Covers the manifest${facts.genTime ? ` at ${facts.genTime.toISOString()}` : ""}.`,
      }
    : { check: "timestamp", status: "fail", detail: "The token covers another manifest." };
}

/** Every part of a capture against its record, in `CAPTURE_PARTS` order. */
export function captureChecks(
  row: CaptureRow,
  files: Readonly<Record<CapturePart, StoredFile | null>>,
): CaptureCheck[] {
  const manifest = files.manifest
    ? Option.getOrNull(decodeManifestHashes(new TextDecoder().decode(files.manifest.bytes)))
    : null;

  return [
    fileCheck("original", files.original, [row.sha256, manifest?.sha256.original]),
    fileCheck("stamped", files.stamped, [row.stampedSha256, manifest?.sha256.stamped]),
    fileCheck("manifest", files.manifest, [row.manifestSha256]),
    timestampCheck(row, files.timestamp),
  ];
}
