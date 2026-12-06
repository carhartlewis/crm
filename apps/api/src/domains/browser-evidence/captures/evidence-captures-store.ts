import type { CaptureManifest } from "@comp/core/evidence-capture";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { ComplianceKit } from "../../compliance/compliance-kit.ts";
import type { StoreCall } from "../../compliance/context.ts";
import type { StoredFile } from "../../compliance/files.ts";
import type { Actor } from "../../records/record-writes.ts";
import type { CaptureRow } from "./capture-files.ts";
import { pgEvidenceCapturesStore } from "./evidence-captures-store-pg.ts";

/**
 * The port for evidence captures' rows and files (ADR 0058, ADR 0062). Rows are written once and
 * never edited; files live in the compliance file storage. `evidence-captures-store-pg.ts` is the
 * Postgres adapter.
 */

type Call<A> = Effect.Effect<A, StoreError>;

/** A new capture row, with the manifest it stores as canonical JSON. */
export interface NewCaptureRow extends CaptureRow {
  readonly manifest: CaptureManifest;
}

export interface EvidenceCapturesStoreService {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /**
   * What a new capture names, read in one transaction: whether its evidence item is in the
   * workspace (true when it names none), and its member's name.
   */
  readonly captureContext: (
    workspaceId: string,
    evidenceId: string | null,
    userId: string | null,
  ) => Call<{ readonly evidenceFound: boolean; readonly memberName: string | null }>;
  readonly insert: (row: NewCaptureRow) => Call<void>;
  /** The capture in the caller's workspace, after the membership check, or `NotFound`. */
  readonly row: (actor: Actor, label: string, id: string) => StoreCall<CaptureRow>;
  readonly putFile: (key: string, file: StoredFile) => Call<void>;
  /** Null when there is no file at `key`. */
  readonly readFile: (key: string) => Call<StoredFile | null>;
}

export class EvidenceCapturesStore extends Context.Service<
  EvidenceCapturesStore,
  EvidenceCapturesStoreService
>()("@comp/api/browser-evidence/EvidenceCapturesStore") {
  /** The Postgres adapter, with files in the compliance storage; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    EvidenceCapturesStore,
    Effect.gen(function* () {
      return pgEvidenceCapturesStore(yield* ComplianceKit);
    }),
  );
}
