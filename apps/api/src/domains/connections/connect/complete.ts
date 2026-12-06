import { type CompleteConnection, Invalid, NotFound, UpstreamUnavailable } from "@comp/core/api";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { Kv } from "../../../platform/kv.ts";
import { ApiKeyChecker } from "../api-key-checker.ts";
import { ROLE_CHECK_MESSAGES, verifyRole } from "../aws/aws-roles.ts";
import { AwsSts } from "../aws/aws-sts.ts";
import { ConnectionSettings } from "../connection-settings.ts";
import type { Actor } from "../connections.ts";
import { callerIn, resolveEntry } from "../connections-access.ts";
import { kvDelete, kvGet } from "../connections-kv-adapter.ts";
import { startKey } from "../connections-rules.ts";
import { ConnectionStore } from "../connections-store.ts";
import type { StoredCredential } from "../credentials.ts";
import { openPending } from "./pending.ts";
import { makeSave } from "./save.ts";

/** The longest value an `api-key` field takes. */
const FIELD_MAX = 4096;

/** Finishes an `aws-role` or `api-key` connect after one check against the upstream (9.1.3). */
export const makeComplete = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const kv = yield* Kv;
  const { entries, sealer } = yield* ConnectionSettings;
  const sts = yield* AwsSts;
  const apiKeys = yield* ApiKeyChecker;
  const { save, afterSave } = yield* makeSave;

  return Effect.fn("Connections.complete")(function* (
    actor: Actor,
    connectionId: string,
    input: CompleteConnection,
  ) {
    const pending = yield* openPending(
      sealer,
      connectionId,
      yield* kvGet(kv, startKey(connectionId)),
    );

    if (
      !pending ||
      pending.userId !== actor.userId ||
      pending.workspaceId !== actor.activeWorkspaceId
    )
      return yield* new NotFound({
        message: "That connect expired or was started by someone else. Start again.",
      });

    const { result: resolved } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        yield* callerIn(tx, actor);

        return yield* resolveEntry(tx, entries, pending.workspaceId, pending.integration);
      }),
    );

    if (!resolved || resolved.entry.connect.kind !== input.kind)
      return yield* new Invalid({ message: "That connect expects other details." });

    const { entry } = resolved;
    let credential: StoredCredential;
    let accountKey = "";

    if (input.kind === "aws-role") {
      const externalId = pending.externalId;

      if (!externalId) return yield* new Invalid({ message: "Start the connect again." });

      const check = yield* verifyRole(sts, input.role_arn, externalId).pipe(
        Effect.mapError((error) => new UpstreamUnavailable({ message: error.message })),
      );

      if (!check.ok) return yield* new Invalid({ message: ROLE_CHECK_MESSAGES[check.reason] });

      credential = { kind: "aws-role", roleArn: input.role_arn.trim(), externalId };
      accountKey = check.accountId;
    } else {
      const fields = entry.connect.kind === "api-key" ? entry.connect.fields : [];
      const values: Record<string, string> = {};

      for (const field of fields) {
        const value = input.values[field.key]?.trim() ?? "";

        if (value === "" || value.length > FIELD_MAX)
          return yield* new Invalid({ message: `Enter ${field.label}.` });

        values[field.key] = value;
      }

      const check = yield* apiKeys.check(entry.id, values).pipe(
        Effect.mapError(
          () =>
            new UpstreamUnavailable({
              message: `${entry.name} could not be reached. Try again.`,
            }),
        ),
      );

      if (!check.ok)
        return yield* new Invalid({
          message:
            check.reason === "invalid"
              ? `These are not ${entry.name} keys.`
              : `${entry.name} refused these keys.`,
        });

      credential = { kind: "api-key", values };
      accountKey = check.accountKey;
    }

    const now = yield* DateTime.nowAsDate;

    const saved = yield* store.transact((tx) =>
      save(tx, pending, resolved, credential, accountKey, now),
    );

    yield* kvDelete(kv, startKey(connectionId));
    yield* afterSave(saved.result);

    return { connection_id: saved.result.id, txid: saved.txid };
  }, dieOnStoreError);
});
