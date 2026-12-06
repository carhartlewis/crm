import { Context, Effect, Layer, type Option } from "effect";
import { AppConfig } from "../../../config.ts";
import type { StoreError } from "../../../platform/failures.ts";
import { Kv } from "../../../platform/kv.ts";
import { slackOAuthAdapter } from "./slack-oauth-adapter.ts";

/** Slack's team and user for a sign-in's code. */
export interface SlackGrant {
  readonly teamId: string;
  readonly slackUserId: string;
}

export interface SlackOAuthService {
  /** Whether Comp AI's Slack app is configured. */
  readonly configured: boolean;
  /** Slack's sign-in URL for `state`. */
  readonly authorizeUrl: (state: string) => URL;
  readonly put: (key: string, value: string, seconds: number) => Effect.Effect<void, StoreError>;
  /** Reads `key` once. */
  readonly take: (key: string) => Effect.Effect<string | null, StoreError>;
  /** Slack's team and user for a sign-in's code; none when Slack refuses it. */
  readonly exchange: (code: string) => Effect.Effect<Option.Option<SlackGrant>, StoreError>;
}

/**
 * The port to Link Slack's sign-in (spec 9.1.1): Redis for the pending sign-ins and handoffs, and
 * Slack's OAuth endpoint. `slack-oauth-adapter.ts` is the adapter; tests give a fake.
 */
export class SlackOAuth extends Context.Service<SlackOAuth, SlackOAuthService>()(
  "@comp/api/connections/SlackOAuth",
) {
  /** Comp AI's Slack app from `AppConfig`, over `Kv`. */
  static readonly layer = Layer.effect(
    SlackOAuth,
    Effect.gen(function* () {
      return SlackOAuth.of(slackOAuthAdapter(yield* AppConfig, yield* Kv));
    }),
  );
}
