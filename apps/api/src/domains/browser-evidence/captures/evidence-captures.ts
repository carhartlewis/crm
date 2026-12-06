import {
  CAPTURE_MANIFEST_VERSION,
  CAPTURE_MAX_BYTES,
  type CaptureManifest,
  canonicalJson,
  stampLines,
} from "@comp/core/evidence-capture";
import { NotFound } from "@comp/core/api";
import { createId, ID_PREFIXES, isRecordId } from "@comp/core/ids";
import { sniffImageType } from "@comp/core/storage";
import { Context, DateTime, Effect, Layer, Ref } from "effect";
import { zipSync } from "fflate";
import { dieOnStoreError } from "../../../platform/failures.ts";
import type { ComplianceError } from "../../compliance/context.ts";
import { sha256Hex, type StoredFile } from "../../compliance/files.ts";
import type { Actor } from "../../records/record-writes.ts";
import type { CaptureInput, CaptureStore, CreatedCapture } from "../contracts.ts";
import { CaptureRefused, type NotWorkspaceMember } from "../errors.ts";
import { type AgentUploadInput, agentUpload, type UploadCaller } from "./agent-upload.ts";
import {
  auditReadme,
  CAPTURE_PARTS,
  type CaptureDetail,
  type CapturePart,
  type CaptureRow,
  type CaptureVerification,
  captureChecks,
  captureKey,
  CONTENT_TYPES,
  detailOf,
  FILE_NAMES,
  keyOf,
  type NamedFile,
} from "./capture-files.ts";
import { EvidenceCapturesStore } from "./evidence-captures-store.ts";
import { timestampFacts } from "./rfc3161.ts";
import { stampPdf } from "./stamp-adapter.ts";
import { TimestampAuthorityPort } from "./timestamp-adapter.ts";

/**
 * Evidence captures (ADR 0058, spec 4): the API is the witness. It takes a PNG that trusted code
 * captured, with the facts that code read from the browser, hashes it itself, records its own
 * receive time, keeps the original unchanged, writes a stamped PDF and a manifest, and asks a
 * timestamp authority for a token over the manifest's hash. Rows and files are never edited.
 * Members read the files, verify them, and download an audit package.
 */

export interface EvidenceCapturesService extends CaptureStore {
  /** Whether the user is a member of the workspace: the agent's upload checks it each time. */
  readonly isMember: (workspaceId: string, userId: string) => Effect.Effect<boolean>;
  /** The agent's upload: a chat capture, for a member of the token's workspace only. */
  readonly upload: (
    caller: UploadCaller,
    input: AgentUploadInput,
  ) => Effect.Effect<CreatedCapture, CaptureRefused | NotWorkspaceMember>;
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

const fileNotFound = () =>
  new NotFound({ message: "No capture file with that id in this workspace." });

/** Why a capture's bytes or facts can't be stored, or null when they can. */
function refusalOf(input: CaptureInput) {
  const { png, facts } = input;

  if (png.byteLength === 0) return "The capture is empty.";

  if (png.byteLength > CAPTURE_MAX_BYTES)
    return `A capture is at most ${CAPTURE_MAX_BYTES / 1024 / 1024} MB.`;

  if (sniffImageType(png) !== "image/png") return "A capture is a PNG image.";

  if (!isHttp(facts.url)) return "A capture's page has an http(s) address.";

  if (input.evidenceId !== null && !isRecordId(ID_PREFIXES.evidence, input.evidenceId))
    return "That evidence item id is not valid.";

  return null;
}

export class EvidenceCaptures extends Context.Service<EvidenceCaptures, EvidenceCapturesService>()(
  "@comp/api/browser-evidence/EvidenceCaptures",
) {
  /** Needs `EvidenceCapturesStore` and `TimestampAuthorityPort`. */
  static readonly layer = Layer.effect(
    EvidenceCaptures,
    Effect.gen(function* () {
      const store = yield* EvidenceCapturesStore;
      const { authority: tsa } = yield* TimestampAuthorityPort;
      const warnedTsa = yield* Ref.make(false);

      /** A token over the digest, or null; the first missing token of a process is logged. */
      const stamp = Effect.fnUntraced(function* (digest: Uint8Array) {
        if (!tsa) return null;

        const answer = yield* tsa.stamp(digest);

        if (answer.ok) return answer.response;

        if (!(yield* Ref.getAndSet(warnedTsa, true)))
          yield* Effect.logWarning(
            `evidence captures: no timestamp from ${tsa.url}: ${answer.reason}`,
          );

        return null;
      });

      const create = Effect.fn("EvidenceCaptures.create")(function* (input: CaptureInput) {
        const { png, facts, workspaceId } = input;
        const refusal = refusalOf(input);

        if (refusal) return yield* new CaptureRefused({ message: refusal });

        const { evidenceFound, memberName } = yield* store.captureContext(
          workspaceId,
          input.evidenceId,
          input.actor.userId,
        );

        if (!evidenceFound)
          return yield* new CaptureRefused({
            message: "No evidence item with that id in this workspace.",
          });

        const id = createId(ID_PREFIXES.evidence_capture);
        const receivedAt = yield* DateTime.nowAsDate;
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

        const pdf = yield* stampPdf({
          png,
          captureId: id,
          lines: stampLines(draft, memberName),
          createdAt: receivedAt,
          title: facts.title,
        }).pipe(
          Effect.catchTag("StampFailed", (failed) =>
            Effect.logWarning("evidence captures: the PNG could not be stamped", failed.cause).pipe(
              Effect.andThen(
                Effect.fail(
                  new CaptureRefused({
                    message: "The capture is not a PNG image that can be read.",
                  }),
                ),
              ),
            ),
          ),
        );

        const stampedSha256 = sha256Hex(pdf);

        const manifest: CaptureManifest = {
          ...draft,
          sha256: { original: sha256, stamped: stampedSha256 },
        };

        const manifestBytes = bytesOf(canonicalJson(manifest));
        const manifestSha256 = sha256Hex(manifestBytes);

        yield* store.putFile(files.original, { bytes: png, contentType: CONTENT_TYPES.original });
        yield* store.putFile(files.stamped, { bytes: pdf, contentType: CONTENT_TYPES.stamped });
        yield* store.putFile(captureKey(workspaceId, id, "manifest"), {
          bytes: manifestBytes,
          contentType: CONTENT_TYPES.manifest,
        });

        const token = yield* stamp(hexBytes(manifestSha256));
        const timestampKey = token ? captureKey(workspaceId, id, "timestamp") : null;

        if (timestampKey && token)
          yield* store.putFile(timestampKey, {
            bytes: token,
            contentType: CONTENT_TYPES.timestamp,
          });

        yield* store.insert({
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
          manifest,
          timestampKey,
          timestampAt: token ? (timestampFacts(token)?.genTime ?? null) : null,
          tsaUrl: token ? (tsa?.url ?? null) : null,
        });

        return {
          id,
          sha256,
          stampedSha256,
          capturedAt: facts.capturedAt,
          receivedAt: receivedAt.toISOString(),
          timestamped: token !== null,
        };
      }, dieOnStoreError);

      const isMember = Effect.fn("EvidenceCaptures.isMember")(function* (
        workspaceId: string,
        userId: string,
      ) {
        return yield* store.isMember(workspaceId, userId);
      }, dieOnStoreError);

      const get = Effect.fn("EvidenceCaptures.get")(function* (actor: Actor, id: string) {
        return detailOf(yield* store.row(actor, "read capture", id));
      }, dieOnStoreError);

      /** One part's file; null for a timestamp that never came. */
      const partOf = Effect.fnUntraced(function* (row: CaptureRow, part: CapturePart) {
        const key = keyOf(row, part);

        return key ? yield* store.readFile(key) : null;
      });

      const file = Effect.fn("EvidenceCaptures.file")(function* (
        actor: Actor,
        id: string,
        part: CapturePart,
      ) {
        const row = yield* store.row(actor, "read capture file", id);
        const stored = yield* partOf(row, part);

        if (!stored) return yield* fileNotFound();

        return {
          bytes: stored.bytes,
          contentType: CONTENT_TYPES[part],
          filename: `${id}-${FILE_NAMES[part]}`,
        };
      }, dieOnStoreError);

      const verify = Effect.fn("EvidenceCaptures.verify")(function* (actor: Actor, id: string) {
        const row = yield* store.row(actor, "verify capture", id);

        const [original, stamped, manifest, timestamp] = yield* Effect.forEach(
          CAPTURE_PARTS,
          (part) => partOf(row, part),
          { concurrency: "unbounded" },
        );

        const checks = captureChecks(row, {
          original: original ?? null,
          stamped: stamped ?? null,
          manifest: manifest ?? null,
          timestamp: timestamp ?? null,
        });

        return {
          ok: checks.every((check) => check.status !== "fail"),
          verified_at: (yield* DateTime.nowAsDate).toISOString(),
          checks,
        };
      }, dieOnStoreError);

      const exportZip = Effect.fn("EvidenceCaptures.exportZip")(function* (
        actor: Actor,
        id: string,
      ) {
        const row = yield* store.row(actor, "export capture", id);
        const entries: Record<string, Uint8Array> = {};

        // Four small reads, in a fixed order.
        for (const part of CAPTURE_PARTS) {
          const stored: StoredFile | null = yield* partOf(row, part);

          if (stored) entries[FILE_NAMES[part]] = stored.bytes;
          else if (part !== "timestamp") return yield* fileNotFound();
        }

        entries["README.txt"] = bytesOf(auditReadme(detailOf(row), row.timestampKey !== null));

        return {
          bytes: zipSync(entries, { level: 6, mtime: row.receivedAt }),
          contentType: "application/zip",
          filename: `${id}-audit-package.zip`,
        };
      }, dieOnStoreError);

      const upload = agentUpload({ create, isMember });

      return EvidenceCaptures.of({ create, isMember, upload, get, file, verify, exportZip });
    }),
  );
}
