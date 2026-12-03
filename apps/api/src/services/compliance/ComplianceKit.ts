import { createId } from "@comp/core/ids";
import { Context, Effect, Layer } from "effect";
import { AppConfig } from "../../config.ts";
import { Database } from "../Database.ts";
import { Hub } from "../hub/Hub.ts";
import type { ComplianceDeps } from "./context.ts";
import { complianceFilesOf } from "./files.ts";

/**
 * What the compliance services share (spec 11): the database, the hub's recorder, private file
 * storage, the clock and ids. Tests build `ComplianceDeps` by hand with memory files.
 */
export class ComplianceKit extends Context.Service<ComplianceKit, ComplianceDeps>()(
  "@comp/api/services/compliance/ComplianceKit",
) {
  static readonly layer = Layer.effect(
    ComplianceKit,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const db = yield* Database;
      const hub = yield* Hub;
      const files = complianceFilesOf(config);

      return ComplianceKit.of({
        db,
        hub: { record: hub.record, wake: hub.wake },
        files,
        now: () => new Date(),
        newId: (prefix) => createId(prefix),
      });
    }),
  ).pipe(Layer.provide([Database.layer, Hub.layer]));
}
