/**
 * The port for Jev, the decision model behind the AI Gateway (ADR 0062): it judges messages sent
 * mid-turn and picks the composer's prompt. Null when the API has no AI Gateway key; then
 * messages steer and the composer matches prompts by prefix.
 */
import type { JevRequest, JevResponse } from "@comp/memory/jev";
import { gatewayJev } from "@comp/memory/jev-gateway";
import { Context, Effect, Layer, Option } from "effect";
import { AppConfig } from "../../config.ts";
import { jevCalls } from "./chats-jev-adapter.ts";
import type { JevUnavailable } from "./errors.ts";

export interface ChatsJevService {
  readonly decide: (request: JevRequest) => Effect.Effect<JevResponse, JevUnavailable>;
}

export class ChatsJev extends Context.Service<ChatsJev, ChatsJevService | null>()(
  "@comp/api/chats/ChatsJev",
) {
  static readonly layer = Layer.effect(
    ChatsJev,
    Effect.gen(function* () {
      const { aiGatewayApiKey } = yield* AppConfig;

      return Option.isSome(aiGatewayApiKey) ? jevCalls(gatewayJev()) : null;
    }),
  );
}
