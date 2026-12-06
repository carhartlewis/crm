import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { Kv } from "../../../platform/kv.ts";
import { Postgres } from "../../../platform/postgres.ts";
import { Connections } from "../../connections/connections.ts";
import { pgSigninNotifierStore } from "./signin-notifier-store-pg.ts";

/**
 * What the lost sign-in's Slack nudge reads and writes (ADR 0058): the member's linked Slack
 * users, their teams' bot tokens, the message, and a counter per loss window.
 * `signin-notifier-store-pg.ts` is the adapter.
 */

type Call<A> = Effect.Effect<A, StoreError>;

export interface SigninNotifierStoreService {
  /** The member's linked Slack users in the workspace. */
  readonly slackUsers: (
    workspaceId: string,
    userId: string,
  ) => Call<readonly { readonly teamId: string; readonly slackUserId: string }[]>;
  /** The bot token of the team's Slack connection, or null. */
  readonly botToken: (teamId: string) => Call<string | null>;
  /** Posts a direct message from the bot to a Slack user. */
  readonly post: (token: string, slackUserId: string, text: string) => Call<void>;
  /** Counts one call under `key` in a window that starts at the first; the count so far. */
  readonly count: (key: string, windowSeconds: number) => Call<number>;
}

export class SigninNotifierStore extends Context.Service<
  SigninNotifierStore,
  SigninNotifierStoreService
>()("@comp/api/browser-evidence/SigninNotifierStore") {
  /** Postgres, Slack through `Connections`, and Redis; needs `Postgres`, `Connections`, `Kv`. */
  static readonly layer = Layer.effect(
    SigninNotifierStore,
    Effect.gen(function* () {
      const connections = yield* Connections;

      return pgSigninNotifierStore(yield* Postgres, connections.slack, yield* Kv);
    }),
  );
}
