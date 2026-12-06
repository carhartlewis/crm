import { createId } from "@comp/core/ids";
import { Clock, Context, Effect, Layer } from "effect";
import { AppConfig } from "../../config.ts";
import { Database } from "../../platform/database.ts";
import { makeHubRecorder } from "../hub/hub-recorder-adapter.ts";
import type { ComplianceDeps } from "./context-pg.ts";
import { complianceFilesOf } from "./files-adapter.ts";

/**
 * What the compliance store adapters share (spec 11): the database, the hub's recorder, private
 * file storage and ids. Needs `AppConfig`, `Database` and `Hub`; tests give a hand-made
 * `ComplianceDeps` with memory files through `Layer.succeed`.
 */
export class ComplianceKit extends Context.Service<ComplianceKit, ComplianceDeps>()(
  "@comp/api/compliance/ComplianceKit",
) {
  static readonly layer = Layer.effect(
    ComplianceKit,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const db = yield* Database;
      const hub = yield* makeHubRecorder();
      const clock = yield* Clock.Clock;

      return ComplianceKit.of({
        db,
        hub,
        files: complianceFilesOf(config),
        now: () => new Date(clock.currentTimeMillisUnsafe()),
        newId: (prefix) => createId(prefix),
      });
    }),
  );
}
