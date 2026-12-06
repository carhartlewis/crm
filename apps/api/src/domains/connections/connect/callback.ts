import type { AuthorizationCallback, Credentials } from "@comp/integrations/oauth";
import { DateTime, Effect, Option } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { Kv } from "../../../platform/kv.ts";
import { ConnectionSettings } from "../connection-settings.ts";
import type { CallbackParams } from "../connections.ts";
import { type Resolved, resolveEntry } from "../connections-access.ts";
import { kvTake } from "../connections-kv-adapter.ts";
import { redirectKey } from "../connections-rules.ts";
import { ConnectionStore } from "../connections-store.ts";
import type { StoredCredential } from "../credentials.ts";
import { OAuthFailed } from "../errors.ts";
import { ConnectionUpstreams } from "../upstreams.ts";
import { openPending, type Pending } from "./pending.ts";
import { makeSave } from "./save.ts";

/**
 * The OAuth redirect of `mcp-oauth` and `oauth` entries (spec 9.1.3). The single-use `state` binds
 * it to the start; the callback redeems the code, saves the connection and sends the browser back
 * to Personal settings → Connections with the outcome.
 */
export const makeCallback = Effect.gen(function* () {
  const store = yield* ConnectionStore;
  const kv = yield* Kv;
  const settings = yield* ConnectionSettings;
  const upstreams = yield* ConnectionUpstreams;
  const { save, afterSave } = yield* makeSave;

  const page = (params: Record<string, string>) => {
    const url = new URL(settings.page);

    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    return url;
  };

  /** Redeems the code and saves the connection; the member who installs Slack is linked. */
  const finishRedirect = Effect.fnUntraced(function* (
    pending: Pending,
    resolved: Resolved,
    code: string,
    iss: string | null,
  ) {
    const { entry } = resolved;
    const connect = entry.connect;
    const now = yield* DateTime.nowAsDate;
    let credential: StoredCredential;
    let accountKey = "";
    let slackUserId: string | null = null;

    if (connect.kind === "mcp-oauth") {
      const callback: AuthorizationCallback = iss ? { code, iss } : { code };

      const { codeVerifier: _used, ...result } = yield* upstreams.completeMcp(
        { ...entry, connect },
        // SAFETY: `begin` stored the SDK's own pending `Credentials` here.
        (pending.mcp ?? {}) as Credentials,
        callback,
      );

      credential = { kind: "mcp-oauth", ...result };
    } else if (connect.kind === "oauth") {
      const client = settings.oauthClients[connect.client];

      if (!client)
        return yield* new OAuthFailed({ message: `${entry.name} is not set up`, cause: null });

      const grant = yield* upstreams.exchangeCode(connect, client, code);

      credential = { kind: "oauth", client: connect.client, tokens: grant.tokens };
      accountKey = grant.accountKey;
      slackUserId = grant.slackUserId;
    } else {
      return yield* new OAuthFailed({
        message: `${entry.id} does not connect with a redirect`,
        cause: null,
      });
    }

    const { result } = yield* store.transact((tx) =>
      Effect.gen(function* () {
        const saved = yield* save(tx, pending, resolved, credential, accountKey, now);

        if (connect.kind === "oauth" && connect.client === "slack" && slackUserId) {
          yield* tx.linkSlackMember({
            workspaceId: pending.workspaceId,
            userId: pending.userId,
            teamId: accountKey,
            slackUserId,
            createdAt: now,
          });
        }

        return saved;
      }),
    );

    yield* afterSave(result);

    return result;
  });

  return Effect.fn("Connections.callback")(function* (
    userId: string | null,
    params: CallbackParams,
  ) {
    if (!params.state) return page({ error: "invalid" });

    const state = params.state;

    const pending = yield* openPending(
      settings.sealer,
      state,
      yield* kvTake(kv, redirectKey(state)),
    );

    if (!pending) return page({ error: "expired" });

    // A different signed-in user can't finish someone else's sign-in.
    if (userId !== null && pending.userId !== userId) return page({ error: "wrong_user" });

    const { result: resolved } = yield* store.transact((tx) =>
      resolveEntry(tx, settings.entries, pending.workspaceId, pending.integration),
    );

    if (!resolved) return page({ error: "invalid" });

    const app = resolved.entry.id;

    if (params.error || !params.code)
      return page({ error: params.error === "access_denied" ? "denied" : "failed", app });

    const saved = yield* finishRedirect(pending, resolved, params.code, params.iss).pipe(
      Effect.tapError((error) => Effect.logWarning(`connections: ${app} sign-in failed`, error)),
      Effect.option,
    );

    return Option.isSome(saved)
      ? page({ connected: app, connection: saved.value.id })
      : page({ error: "failed", app });
  }, dieOnStoreError);
});
