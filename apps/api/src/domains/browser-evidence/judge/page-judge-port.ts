import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../../config.ts";
import type { PageJudge } from "../contracts.ts";
import { unavailablePageJudge } from "./page-judge.ts";
import { httpPageJudge } from "./page-judge-adapter.ts";

/**
 * The agent's page judge as an Effect service (ADR 0061): the `comp` agent at `AGENT_URL`, called
 * with `AGENT_PROXY_SECRET`. Without the secret every capture waits for a judge. Tests provide
 * `createFixturePageJudge` (`page-judge-memory.ts`) with `Layer.succeed`.
 */
export class PageJudgePort extends Context.Service<PageJudgePort, PageJudge>()(
  "@comp/api/browser-evidence/PageJudgePort",
) {
  /** Needs `AppConfig`. */
  static readonly layer = Layer.effect(
    PageJudgePort,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      return Option.match(config.agentProxySecret, {
        onNone: () => unavailablePageJudge,
        onSome: (secret) => httpPageJudge(config.agentUrl, Redacted.value(secret)),
      });
    }),
  );
}
