import {
  CAPTURE_MANIFEST_VERSION,
  CAPTURE_MAX_BYTES,
  type CaptureManifest,
  canonicalJson,
  stampLines,
} from "@comp/core/evidence-capture";
import { ID_PREFIXES, isRecordId } from "@comp/core/ids";
import { sniffImageType } from "@comp/core/storage";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { zipSync } from "fflate";
import { AppConfig } from "../config.ts";
import {
  CaptureRefused,
  type CaptureInput,
  type CaptureStore,
  type CreatedCapture,
} from "./browser-evidence/contracts.ts";
import {
  type TimestampClient,
  timestampClient,
  timestampFacts,
} from "./browser-evidence/rfc3161.ts";
import { stampedPdf } from "./browser-evidence/stamp.ts";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  notFound,
  roleIn,
} from "./compliance/context.ts";
import { sha256Hex, type StoredFile } from "./compliance/files.ts";
import type { Actor } from "./record-writes.ts";
import type { DbTx } from "./txid.ts";

/**
 * Evidence captures (ADR 0058, spec 4): the API is the witness. It takes a PNG that trusted code
 * captured, with the facts that code read from the browser, hashes it itself, records its own
 * receive time, keeps the original unchanged, writes a stamped PDF and a manifest, and asks a
 * timestamp authority for a token over the manifest's hash. Rows and files are never edited.
 * Members read the files, verify them, and download an audit package.
 */

/** The files of a capture, as members download them. */
export const CAPTURE_PARTS = ["original", "stamped", "manifest", "timestamp"] as const;

export type CapturePart = (typeof CAPTURE_PARTS)[number];

const FILE_NAMES: Record<CapturePart, string> = {
  original: "original.png",
  stamped: "stamped.pdf",
  manifest: "manifest.json",
  timestamp: "timestamp.tsr",
};

const CONTENT_TYPES: Record<CapturePart, string> = {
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

export interface EvidenceCapturesService extends CaptureStore {
  /** Whether the user is a member of the workspace: the agent's upload checks it each time. */
  readonly isMember: (workspaceId: string, userId: string) => Promise<boolean>;
  readonly get: (actor: Actor, id: string) => Effect.Effect<CaptureDetail, ComplianceError>;
  readonly file: (
    actor: Actor,
    id: string,
    part: CapturePart,
  ) => Effect.Effect<NamedFile, ComplianceError>;
  readonly verify: (
    actor: Actor,
    id: string,
  ) => Effect.Effect<CaptureVerification, ComplianceError>;
  /** The four files and a README with the commands that check them, as one zip. */
  readonly exportZip: (actor: Actor, id: string) => Effect.Effect<NamedFile, ComplianceError>;
}

export interface EvidenceCapturesDeps extends ComplianceDeps {
  /** Null when no timestamp authority is configured. */
  readonly tsa: TimestampClient | null;
  readonly log: (message: string, cause?: unknown) => void;
}

const bytesOf = (text: string) => new TextEncoder().encode(text);

const hexBytes = (hex: string) => Uint8Array.fromHex(hex);

const isHttp = (address: string) => {
  try {
    const { protocol } = new URL(address);

    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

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

const detailOf = (row: {
  readonly id: string;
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
  readonly timestampKey: string | null;
  readonly timestampAt: Date | null;
  readonly tsaUrl: string | null;
}): CaptureDetail => ({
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

/** The capture row in the caller's workspace, or a refusal. */
async function rowOf(tx: DbTx, workspaceId: string, id: string) {
  const row = await tx.orm.public.EvidenceCapture.where({ workspaceId, id }).first();

  if (!row) throw notFound("capture");

  return row;
}

interface CaptureKeys {
  readonly id: string;
  readonly workspaceId: string;
  readonly fileKey: string;
  readonly stampedKey: string;
  readonly timestampKey: string | null;
}

/** Where a part of a capture is stored; null for a timestamp that never came. */
function keyOf(row: CaptureKeys, part: CapturePart) {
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

export function makeEvidenceCaptures(deps: EvidenceCapturesDeps): EvidenceCapturesService {
  const read = complianceRead(deps);
  let warnedTsa = false;

  const stamp = async (digest: Uint8Array) => {
    if (!deps.tsa) return null;

    const answer = await deps.tsa.stamp(digest);

    if (answer.ok) return answer.response;

    if (!warnedTsa) {
      warnedTsa = true;
      deps.log(`evidence captures: no timestamp from ${deps.tsa.url}: ${answer.reason}`);
    }

    return null;
  };

  const create = async (input: CaptureInput): Promise<CreatedCapture> => {
    const { png, facts, workspaceId } = input;

    if (png.byteLength === 0) throw new CaptureRefused("The capture is empty.");

    if (png.byteLength > CAPTURE_MAX_BYTES)
      throw new CaptureRefused(`A capture is at most ${CAPTURE_MAX_BYTES / 1024 / 1024} MB.`);

    if (sniffImageType(png) !== "image/png") throw new CaptureRefused("A capture is a PNG image.");

    if (!isHttp(facts.url)) throw new CaptureRefused("A capture's page has an http(s) address.");

    if (input.evidenceId !== null && !isRecordId(ID_PREFIXES.evidence, input.evidenceId))
      throw new CaptureRefused("That evidence item id is not valid.");

    const { memberName } = await deps.db.transaction(async (tx) => {
      if (input.evidenceId !== null) {
        const evidence = await tx.orm.public.Evidence.where({
          workspaceId,
          id: input.evidenceId,
        }).first();

        if (!evidence) throw new CaptureRefused("No evidence item with that id in this workspace.");
      }

      const user = input.actor.userId
        ? await tx.orm.public.User.where({ id: input.actor.userId }).first()
        : null;

      return { memberName: user?.name ?? null };
    });

    const id = deps.newId(ID_PREFIXES.evidence_capture);
    const receivedAt = deps.now();
    const sha256 = sha256Hex(png);

    const files = {
      original: captureKey(workspaceId, id, "original"),
      stamped: captureKey(workspaceId, id, "stamped"),
    };

    const draft: CaptureManifest = {
      version: CAPTURE_MANIFEST_VERSION,
      id,
      workspaceId,
      evidenceId: input.evidenceId,
      actor: input.actor,
      facts,
      receivedAt: receivedAt.toISOString(),
      sha256: { original: sha256, stamped: "" },
      files,
    };

    let pdf: Uint8Array;

    try {
      pdf = await stampedPdf({
        png,
        captureId: id,
        lines: stampLines(draft, memberName),
        createdAt: receivedAt,
        title: facts.title,
      });
    } catch (cause) {
      deps.log("evidence captures: the PNG could not be stamped", cause);
      throw new CaptureRefused("The capture is not a PNG image that can be read.");
    }

    const stampedSha256 = sha256Hex(pdf);

    const manifest: CaptureManifest = {
      ...draft,
      sha256: { original: sha256, stamped: stampedSha256 },
    };

    const manifestBytes = bytesOf(canonicalJson(manifest));
    const manifestSha256 = sha256Hex(manifestBytes);

    await deps.files.put(files.original, { bytes: png, contentType: CONTENT_TYPES.original });
    await deps.files.put(files.stamped, { bytes: pdf, contentType: CONTENT_TYPES.stamped });
    await deps.files.put(captureKey(workspaceId, id, "manifest"), {
      bytes: manifestBytes,
      contentType: CONTENT_TYPES.manifest,
    });

    const token = await stamp(hexBytes(manifestSha256));
    const timestampKey = token ? captureKey(workspaceId, id, "timestamp") : null;

    if (timestampKey && token)
      await deps.files.put(timestampKey, { bytes: token, contentType: CONTENT_TYPES.timestamp });

    const timestampAt = token ? (timestampFacts(token)?.genTime ?? null) : null;

    await deps.db.transaction(async (tx) => {
      await tx.orm.public.EvidenceCapture.create({
        id,
        workspaceId,
        evidenceId: input.evidenceId,
        originKind: input.actor.kind,
        originId: input.actor.originId,
        actorUserId: input.actor.userId,
        url: facts.url,
        title: facts.title,
        capturedAt: new Date(facts.capturedAt),
        receivedAt,
        sha256,
        stampedSha256,
        manifestSha256,
        fileKey: files.original,
        stampedKey: files.stamped,
        manifest: JSON.parse(canonicalJson(manifest)),
        timestampKey,
        timestampAt,
        tsaUrl: token ? (deps.tsa?.url ?? null) : null,
      });
    });

    return {
      id,
      sha256,
      stampedSha256,
      capturedAt: facts.capturedAt,
      receivedAt: receivedAt.toISOString(),
      timestamped: token !== null,
    };
  };

  return {
    create,

    isMember: async (workspaceId, userId) =>
      (await deps.db.transaction((tx) => roleIn(tx, workspaceId, userId))) !== null,

    get: (actor, id) =>
      read(actor, "read capture", async ({ tx, caller }) =>
        detailOf(await rowOf(tx, caller.workspaceId, id)),
      ),

    file: (actor, id, part) =>
      read(actor, "read capture file", async ({ tx, caller }) => {
        const row = await rowOf(tx, caller.workspaceId, id);
        const key = keyOf(row, part);
        const file = key ? await deps.files.read(key) : null;

        if (!file) throw notFound("capture file");

        return {
          bytes: file.bytes,
          contentType: CONTENT_TYPES[part],
          filename: `${id}-${FILE_NAMES[part]}`,
        };
      }),

    verify: (actor, id) =>
      read(actor, "verify capture", async ({ tx, caller }) => {
        const row = await rowOf(tx, caller.workspaceId, id);

        const [original, stamped, manifestFile, token] = await Promise.all(
          CAPTURE_PARTS.map((part) => {
            const key = keyOf(row, part);

            return key ? deps.files.read(key) : Promise.resolve(null);
          }),
        );

        const manifest = manifestFile
          ? Option.getOrNull(decodeManifestHashes(new TextDecoder().decode(manifestFile.bytes)))
          : null;

        const timestampCheck = (): CaptureCheck => {
          if (!row.timestampKey)
            return {
              check: "timestamp",
              status: "missing",
              detail: "No timestamp authority answered.",
            };

          if (!token)
            return { check: "timestamp", status: "fail", detail: "The token is missing." };

          const facts = timestampFacts(token.bytes);

          if (!facts)
            return { check: "timestamp", status: "fail", detail: "The token cannot be read." };

          const covered = Buffer.from(facts.digest).toString("hex");

          return covered === row.manifestSha256
            ? {
                check: "timestamp",
                status: "pass",
                detail: `Covers the manifest${facts.genTime ? ` at ${facts.genTime.toISOString()}` : ""}.`,
              }
            : { check: "timestamp", status: "fail", detail: "The token covers another manifest." };
        };

        const checks: CaptureCheck[] = [
          fileCheck("original", original ?? null, [row.sha256, manifest?.sha256.original]),
          fileCheck("stamped", stamped ?? null, [row.stampedSha256, manifest?.sha256.stamped]),
          fileCheck("manifest", manifestFile ?? null, [row.manifestSha256]),
          timestampCheck(),
        ];

        return {
          ok: checks.every((check) => check.status !== "fail"),
          verified_at: deps.now().toISOString(),
          checks,
        };
      }),

    exportZip: (actor, id) =>
      read(actor, "export capture", async ({ tx, caller }) => {
        const row = await rowOf(tx, caller.workspaceId, id);
        const entries: Record<string, Uint8Array> = {};

        for (const part of CAPTURE_PARTS) {
          const key = keyOf(row, part);
          // oxlint-disable-next-line no-await-in-loop -- four small reads, in a fixed order.
          const file = key ? await deps.files.read(key) : null;

          if (file) entries[FILE_NAMES[part]] = file.bytes;
          else if (part !== "timestamp") throw notFound("capture file");
        }

        entries["README.txt"] = bytesOf(auditReadme(detailOf(row), row.timestampKey !== null));

        return {
          bytes: zipSync(entries, { level: 6, mtime: row.receivedAt }),
          contentType: "application/zip",
          filename: `${id}-audit-package.zip`,
        };
      }),
  };
}

export class EvidenceCaptures extends Context.Service<EvidenceCaptures, EvidenceCapturesService>()(
  "@comp/api/services/EvidenceCaptures",
) {
  static readonly layer = Layer.effect(
    EvidenceCaptures,
    Effect.gen(function* () {
      const kit = yield* ComplianceKit;
      const config = yield* AppConfig;

      return makeEvidenceCaptures({
        ...kit,
        tsa: Option.match(config.evidenceTsaUrl, {
          onNone: () => null,
          onSome: (url) => timestampClient(url.href),
        }),
        log: (message, cause) => void Effect.runFork(Effect.logWarning(message, cause)),
      });
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
