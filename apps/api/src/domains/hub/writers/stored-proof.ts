import { Option, Schema } from "effect";

/** What `proof_details` keeps besides the proof's own details, for the `evidence` listener. */
export interface StoredProof {
  readonly details: unknown;
  /** The ERL items the signal proves (8.4). */
  readonly evidenceCodes: readonly string[];
  /** The draft's `validUntil`, ISO; null means the control cadence decides. */
  readonly validUntil: string | null;
  /** The draft's `collectedAt`, ISO; absent or null means the write time. */
  readonly collectedAt?: string | null;
}

const StoredProofSchema = Schema.Struct({
  details: Schema.Unknown,
  evidenceCodes: Schema.Array(Schema.String),
  validUntil: Schema.NullOr(Schema.String),
  collectedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const decodeStoredProof = Schema.decodeUnknownOption(StoredProofSchema);

/** `proof_details` as the ORM reads it. */
export type StoredProofRow = Parameters<typeof decodeStoredProof>[0];

/** The stored proof of a signal row (`proof_details`), or none when it holds no proof. */
export const storedProof = (details: StoredProofRow) =>
  Option.getOrNull(decodeStoredProof(details));
