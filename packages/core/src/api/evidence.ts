import { Schema } from "effect";
import { PROOF_SUMMARY_MAX } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  CaptureFileBody,
  ComplianceErrors,
  ComplianceFile,
  FileBody,
} from "./compliance-common.ts";
import { Patchable, TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

export const AddProof = Schema.Struct({
  /** Made in the browser: `createId("prf")`. A retry with the same id finds the same proof. */
  id: Schema.String,
  summary: Schema.String.check(Schema.isMaxLength(PROOF_SUMMARY_MAX)),
  /** When the proof was collected; now when left out. */
  collected_at: Schema.optional(Schema.String),
  /** An attestation has no file. */
  file: Schema.optional(ComplianceFile),
  /** A browser capture (ADR 0058) instead of a file: its stamped PDF becomes the proof's file. */
  capture_id: Schema.optional(Schema.String),
});

/** A browser capture's record (ADR 0058). Captures don't sync: the proof sheet reads one here. */
export const CaptureDetail = Schema.Struct({
  id: Schema.String,
  evidence_id: Schema.NullOr(Schema.String),
  /** `chat` or `workflow`. */
  origin_kind: Schema.String,
  origin_id: Schema.NullOr(Schema.String),
  actor_user_id: Schema.NullOr(Schema.String),
  url: Schema.String,
  title: Schema.String,
  /** The browser's clock. */
  captured_at: Schema.String,
  /** Comp AI's clock. */
  received_at: Schema.String,
  sha256: Schema.String,
  stamped_sha256: Schema.String,
  manifest_sha256: Schema.String,
  timestamped: Schema.Boolean,
  timestamp_at: Schema.NullOr(Schema.String),
  tsa_url: Schema.NullOr(Schema.String),
});

export type CaptureDetail = typeof CaptureDetail.Type;

/** The files of a capture: the PNG, the stamped PDF, the manifest and the RFC 3161 answer. */
export const CAPTURE_FILE_PARTS = ["original", "stamped", "manifest", "timestamp"] as const;

export const CapturePart = Schema.Literals(CAPTURE_FILE_PARTS);

/** One check of a capture's files against its record. */
export const CaptureCheck = Schema.Struct({
  check: CapturePart,
  status: Schema.Literals(["pass", "fail", "missing"]),
  detail: Schema.String,
});

export const CaptureVerification = Schema.Struct({
  /** True when no check failed; a missing timestamp is not a failure. */
  ok: Schema.Boolean,
  verified_at: Schema.String,
  checks: Schema.Array(CaptureCheck),
});

export type CaptureVerification = typeof CaptureVerification.Type;

export const UpdateEvidence = Schema.Struct({
  /** Owners and admins: true pauses the hub's proofs and tasks for the item, false resumes them. */
  paused: Schema.optional(Schema.Boolean),
  /** Owners and admins: a reason marks the item not applicable, null makes it applicable. */
  not_applicable_reason: Patchable,
  owner_user_id: Patchable,
});

/** Evidence items and their proofs. Proofs are added or revoked, never edited. */
export class EvidenceApi extends HttpApiGroup.make("evidence")
  .add(
    HttpApiEndpoint.post("addProof", "/evidence/:id/proofs", {
      params: { id: Schema.String },
      payload: AddProof,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("updateEvidence", "/evidence/:id", {
      params: { id: Schema.String },
      payload: UpdateEvidence,
      success: TxId,
      error: ComplianceErrors,
    }),
    /** The member who added it, owners and admins. */
    HttpApiEndpoint.post("revokeProof", "/proofs/:id/revoke", {
      params: { id: Schema.String },
      payload: Schema.Struct({ reason: Schema.String }),
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("proofFile", "/proofs/:id/file", {
      params: { id: Schema.String },
      success: FileBody,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getCapture", "/evidence-captures/:id", {
      params: { id: Schema.String },
      success: CaptureDetail,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("captureFile", "/evidence-captures/:id/files/:part", {
      params: { id: Schema.String, part: CapturePart },
      success: CaptureFileBody,
      error: ComplianceErrors,
    }),
    /** Re-reads the files and checks every hash and the timestamp token against the record. */
    HttpApiEndpoint.post("verifyCapture", "/evidence-captures/:id/verify", {
      params: { id: Schema.String },
      success: CaptureVerification,
      error: ComplianceErrors,
    }),
    /** The files and a README with the commands that check them, as one zip. */
    HttpApiEndpoint.get("exportCapture", "/evidence-captures/:id/export", {
      params: { id: Schema.String },
      success: CaptureFileBody,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}
