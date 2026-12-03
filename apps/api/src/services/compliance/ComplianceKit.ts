import { createId } from "@comp/core/ids";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { Database } from "../Database.ts";
import { Hub } from "../hub/Hub.ts";
import type { ComplianceDeps } from "./context.ts";
import { createBlobComplianceFiles, createS3ComplianceFiles } from "./files.ts";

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
      const { blobToken, s3 } = yield* AppConfig;
      const db = yield* Database;
      const hub = yield* Hub;

      // An empty token (a blank line copied from .env.example) means "not set".
      const token = Option.filter(blobToken, (value) => Redacted.value(value) !== "");

      const files = Option.match(token, {
        onSome: (value) => createBlobComplianceFiles(Redacted.value(value)),
        onNone: () =>
          createS3ComplianceFiles({
            bucket: s3.bucket,
            endpoint: s3.endpoint,
            region: s3.region,
            accessKeyId: s3.accessKeyId,
            secretAccessKey: Redacted.value(s3.secretAccessKey),
          }),
      });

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
