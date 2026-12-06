/** Mail bodies in object storage (S3), one named effect per call. */
import { S3Client } from "bun";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { AppConfig } from "../../config.ts";
import { type StoreError, storeCall } from "../../platform/failures.ts";

export const MailBody = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  html: Schema.NullOr(Schema.String),
});

export type MailBody = typeof MailBody.Type;

const decodeBody = Schema.decodeUnknownSync(Schema.fromJsonString(MailBody));

export interface BodyStore {
  readonly put: (key: string, body: MailBody) => Effect.Effect<void, StoreError>;
  readonly read: (key: string) => Effect.Effect<MailBody, StoreError>;
  readonly delete: (key: string) => Effect.Effect<void, StoreError>;
}

/** The bucket policy only publishes public/. Mail stays under private/ and has no browser URL. */
export class MailBodies extends Context.Service<MailBodies, BodyStore>()(
  "@comp/api/mail/MailBodies",
) {
  static readonly layer = Layer.effect(
    MailBodies,
    Effect.gen(function* () {
      const { s3 } = yield* AppConfig;
      const client = new S3Client({ ...s3, secretAccessKey: Redacted.value(s3.secretAccessKey) });

      return MailBodies.of({
        put: (key, body) =>
          storeCall("mail.bodies.put", async () => {
            await client.write(`private/${key}`, JSON.stringify(body), {
              type: "application/json",
            });
          }),
        read: (key) =>
          storeCall("mail.bodies.read", async () =>
            decodeBody(await client.file(`private/${key}`).text()),
          ),
        delete: (key) =>
          storeCall("mail.bodies.delete", async () => {
            await client.delete(`private/${key}`);
          }),
      });
    }),
  );
}
