/**
 * A member's Google Mail access: a Gmail client from their Google tokens, the send limit their
 * account allows, and the rolling 24-hour send count in Redis.
 */
import { SEND_LIMIT_WINDOW_MS, sendLimitFor } from "@comp/core/email";
import { createGmailClient, type GmailClient } from "@comp/mail/gmail";
import { readIdToken } from "@comp/mail/google-oauth";
import { RedisClient } from "bun";
import { Clock, Context, Effect, Layer, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { type StoreError, storeCall } from "../../platform/failures.ts";
import { Auth } from "../auth/auth.ts";
import { MailUnavailable } from "./errors.ts";

export interface MailAccessService {
  /** A Gmail client for the member's Google account, and how many sends a day it allows. */
  readonly authorize: (
    userId: string,
    accountId: string,
  ) => Effect.Effect<{ client: GmailClient; limit: number }, MailUnavailable>;
  /** Counts a send against the mailbox's rolling window; false once it is full. */
  readonly reserve: (
    mailboxId: string,
    draftId: string,
    limit: number,
  ) => Effect.Effect<boolean, StoreError>;
  /** Takes back a send that Google declined. */
  readonly release: (mailboxId: string, draftId: string) => Effect.Effect<void, StoreError>;
}

const reserveSend = `
local t=redis.call('TIME')
local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-tonumber(ARGV[3]))
if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[2]) then return 0 end
redis.call('ZADD',KEYS[1],now,ARGV[1])
redis.call('EXPIRE',KEYS[1],90000)
return 1`;

export class MailAccess extends Context.Service<MailAccess, MailAccessService>()(
  "@comp/api/mail/MailAccess",
) {
  /** Needs `Auth` for the tokens; its Redis connection closes with the layer. */
  static readonly layer = Layer.effect(
    MailAccess,
    Effect.gen(function* () {
      const auth = yield* Auth;
      const config = yield* AppConfig;

      const redis = yield* Effect.acquireRelease(
        Effect.sync(() => new RedisClient(Redacted.value(config.redisUrl))),
        (client) => Effect.sync(() => client.close()),
      );

      return MailAccess.of({
        authorize: Effect.fn("MailAccess.authorize")(function* (userId: string, accountId: string) {
          const tokens = yield* auth
            .googleTokens(userId, accountId)
            .pipe(
              Effect.mapError(
                (error) =>
                  new MailUnavailable({ operation: "mail.googleTokens", cause: error.cause }),
              ),
            );

          const identity = tokens.idToken
            ? readIdToken(tokens.idToken, {
                clientId: config.googleClientId,
                now: yield* Clock.currentTimeMillis,
              })
            : null;

          return {
            client: createGmailClient({ accessToken: tokens.accessToken }),
            limit: sendLimitFor(identity?.hostedDomain ? "workspace" : "gmail"),
          };
        }),
        reserve: (mailboxId, id, limit) =>
          storeCall(
            "mail.reserveSend",
            async () =>
              (await redis.send("EVAL", [
                reserveSend,
                "1",
                `comp:mail:sent:${mailboxId}`,
                id,
                String(limit),
                String(SEND_LIMIT_WINDOW_MS),
              ])) === 1,
          ),
        release: (mailboxId, id) =>
          storeCall("mail.releaseSend", async () => {
            await redis.send("ZREM", [`comp:mail:sent:${mailboxId}`, id]);
          }),
      });
    }),
  );
}
