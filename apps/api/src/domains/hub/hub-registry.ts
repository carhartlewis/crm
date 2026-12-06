import type { HubListener } from "@comp/core/events/listener";
import { gatewayJev } from "@comp/memory/jev-gateway";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { Database } from "../../platform/database.ts";
import { Kv } from "../../platform/kv.ts";
import { makeRunner } from "../../platform/runtime.ts";
import type { DbTx } from "../../platform/txid.ts";
import { complianceFilesOf } from "../compliance/files-adapter.ts";
import { eveAgentSessions } from "../workflows/engine/sessions-adapter.ts";
import type { HubTally } from "./core/context.ts";
import { hubListeners } from "./listeners/index.ts";
import { gatewayTaskWordsWriter } from "./listeners/task-words/words-adapter.ts";
import { gatewayReportReader } from "./listeners/vendor-reports/reader-adapter.ts";
import { type HubWriters, hubWriters } from "./writers/index.ts";

/** The model that names hub tasks through the AI Gateway (ADR 0059). */
const TaskWordsModel = Config.String("TASK_WORDS_MODEL").pipe(
  Config.withDefault("anthropic/claude-haiku-5.5"),
);

/** The model that reads vendor reports through the AI Gateway (spec 9.3). */
const ReportModel = Config.String("REPORT_MODEL").pipe(
  Config.withDefault("anthropic/claude-haiku-5.5"),
);

/** Listeners over one kind of transaction, and the writers each transaction gets. */
export interface HubRegistryOf<Tx, Writers> {
  readonly listeners: readonly HubListener<Tx, Writers, unknown>[];
  /** The writers of one transaction; they count the rows they change through `tally`. */
  readonly writers: (tx: Tx, tally: HubTally) => Writers;
}

/** The listeners the hub runs and the writers their transactions get (ADR 0054, spec 8.3, 8.4). */
export type HubRegistryService = HubRegistryOf<DbTx, HubWriters>;

export class HubRegistry extends Context.Service<HubRegistry, HubRegistryService>()(
  "@comp/api/hub/HubRegistry",
) {
  /**
   * Every listener of `hubListeners`, with the clients the app's config allows. Jev links
   * findings and customer requirements, and the gateway reads reports and names tasks: without
   * `AI_GATEWAY_API_KEY` findings take the fallback link, reports are marked failed and tasks keep
   * the fixed words of their kind. Without `AGENT_PROXY_SECRET` drift drafts wait with
   * `agent_off`, and start once it is set.
   */
  static readonly layer = Layer.effect(
    HubRegistry,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const db = yield* Database;
      const kv = yield* Kv;
      const reportModel = yield* ReportModel;
      const taskWordsModel = yield* TaskWordsModel;
      const runner = yield* makeRunner();
      const gateway = Option.map(config.aiGatewayApiKey, Redacted.value);

      const listeners = hubListeners({
        controlLink: {
          db,
          jev: Option.isSome(gateway) ? gatewayJev() : null,
          cache: kv,
          log: (message) => runner.fork("hub: control link", Effect.logWarning(message)),
        },
        vendorReports: {
          db,
          files: complianceFilesOf(config),
          reader: Option.match(gateway, {
            onSome: (apiKey) => gatewayReportReader({ apiKey, model: reportModel }),
            onNone: () => null,
          }),
          cache: kv,
        },
        taskWords: {
          db,
          writer: Option.match(gateway, {
            onSome: (apiKey) => gatewayTaskWordsWriter({ apiKey, model: taskWordsModel }),
            onNone: () => null,
          }),
        },
        policyDraft: {
          db,
          sessions: Option.match(config.agentProxySecret, {
            onSome: (secret) => eveAgentSessions(config.agentUrl, Redacted.value(secret)),
            onNone: () => null,
          }),
        },
      });

      return HubRegistry.of({ listeners, writers: hubWriters });
    }),
  );
}
