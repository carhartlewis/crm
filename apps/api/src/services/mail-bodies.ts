import { S3Client } from "bun";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { AppConfig } from "../config.ts";

export const MailBody = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  html: Schema.NullOr(Schema.String),
});

export type MailBody = typeof MailBody.Type;

const decodeBody = Schema.decodeUnknownSync(Schema.fromJsonString(MailBody));

export interface BodyStore {
  put(key: string, body: MailBody): Promise<void>;
  read(key: string): Promise<MailBody>;
  delete(key: string): Promise<void>;
}

/** The bucket policy only publishes public/. Mail stays under private/ and has no browser URL. */
export class MailBodies extends Context.Service<MailBodies, BodyStore>()("@comp/api/MailBodies") {
  static readonly layer = Layer.effect(
    MailBodies,
    Effect.gen(function* () {
      const { s3 } = yield* AppConfig;
      const client = new S3Client({ ...s3, secretAccessKey: Redacted.value(s3.secretAccessKey) });

      return {
        async put(key, body) {
          await client.write(`private/${key}`, JSON.stringify(body), { type: "application/json" });
        },
        async read(key) {
          return decodeBody(await client.file(`private/${key}`).text());
        },
        async delete(key) {
          await client.delete(`private/${key}`);
        },
      } satisfies BodyStore;
    }),
  );
}
