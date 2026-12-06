import type { Kv } from "@comp/core/kv";
import { Effect, Option, Schema } from "effect";
import { kvSet } from "../connections-kv-adapter.ts";
import { type CredentialSealer, openText, sealText } from "../credentials-adapter.ts";

/** A start in progress, sealed in KV until `complete` or the callback. */
export const Pending = Schema.Struct({
  workspaceId: Schema.String,
  userId: Schema.String,
  connectionId: Schema.String,
  /** Null: find or add the vendor of the integration when it saves. */
  vendorId: Schema.NullOr(Schema.String),
  integration: Schema.String,
  /** Null when the start left it out: a new connection reads, a reconnect keeps its access. */
  access: Schema.NullOr(Schema.Literals(["read", "write"])),
  reconnect: Schema.Boolean,
  /** `mcp-oauth`: the PKCE verifier and discovery. */
  mcp: Schema.optional(Schema.Unknown),
  /** `aws-role`: the external id this start made. */
  externalId: Schema.optional(Schema.String),
});

export type Pending = typeof Pending.Type;

const decodePending = Schema.decodeUnknownOption(Schema.fromJsonString(Pending));

/** What a pending start's sealed value is bound to: its state or its connection id. */
const pendingData = (key: string) => `pending:${key}`;

/** Seals a start under `key` and keeps it at `kvKey` for `ttlSeconds`. */
export const putPending = Effect.fnUntraced(function* (
  kv: Kv,
  sealer: CredentialSealer,
  kvKey: string,
  key: string,
  pending: Pending,
  ttlSeconds: number,
) {
  const sealed = yield* sealText(sealer, pendingData(key), JSON.stringify(pending));

  yield* kvSet(kv, kvKey, sealed, ttlSeconds);
});

/** The start sealed under `key`, or null when there is none or it does not open. */
export const openPending = Effect.fnUntraced(function* (
  sealer: CredentialSealer,
  key: string,
  sealed: string | null,
) {
  if (!sealed) return null;

  const plain = yield* openText(sealer, pendingData(key), sealed).pipe(Effect.option);

  return Option.getOrNull(Option.flatMap(plain, decodePending));
});
