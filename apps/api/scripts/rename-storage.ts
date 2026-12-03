import { S3Client } from "bun";
import { isLocalUrl } from "./rename-redis.ts";

/**
 * `bun run rename:storage` (spec 4.1, step 5): copies every object of the local RustFS bucket
 * `crm` to `comp` through Bun's `S3Client`, and leaves `crm` in place. The compose healthcheck
 * creates `comp` and its `public/` policy, so run `bun run infra:rename` first. An object that
 * `comp` already holds at the same size is skipped, so a second run copies nothing. Production
 * uses Vercel Blob and needs no copy.
 */

export const FROM_BUCKET = "crm";
export const TO_BUCKET = "comp";

/** One bucket, as the copy reads and writes it. */
export interface Bucket {
  /** One page of keys with their sizes, and the token for the next page. */
  list(token?: string): Promise<{ objects: { key: string; size: number }[]; next?: string }>;
  /** The object's size, or null when it is missing. */
  size(key: string): Promise<number | null>;
  read(key: string): Promise<{ body: ArrayBuffer; type: string }>;
  write(key: string, body: ArrayBuffer, type: string): Promise<void>;
}

export async function copyBucket(from: Bucket, to: Bucket) {
  const result = { copied: 0, skipped: 0 };
  let token: string | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop -- pages one after another.
    const page = await from.list(token);

    for (const object of page.objects) {
      // oxlint-disable-next-line no-await-in-loop -- one object after another.
      if ((await to.size(object.key)) === object.size) {
        result.skipped += 1;
        continue;
      }

      // oxlint-disable-next-line no-await-in-loop -- as above.
      const { body, type } = await from.read(object.key);

      // oxlint-disable-next-line no-await-in-loop -- as above.
      await to.write(object.key, body, type);
      result.copied += 1;
    }

    token = page.next;
  } while (token);

  return result;
}

function s3Bucket(client: S3Client): Bucket {
  return {
    list: async (token) => {
      const page = await client.list(token ? { continuationToken: token } : null);

      return {
        objects: (page.contents ?? []).map((object) => ({
          key: object.key,
          size: object.size ?? 0,
        })),
        next: page.isTruncated ? page.nextContinuationToken : undefined,
      };
    },
    size: async (key) => {
      const file = client.file(key);

      return (await file.exists()) ? (await file.stat()).size : null;
    },
    read: async (key) => {
      const file = client.file(key);
      const { type } = await file.stat();

      return { body: await file.arrayBuffer(), type };
    },
    write: async (key, body, type) => {
      await client.write(key, body, { type });
    },
  };
}

if (import.meta.main) {
  const endpoint = process.env["S3_ENDPOINT"] ?? "http://127.0.0.1:59000";

  if (!isLocalUrl(endpoint) && process.env["ALLOW_REMOTE_MIGRATE"] !== "1") {
    console.error(
      `rename:storage: refusing non-local storage host "${new URL(endpoint).hostname}". Set ALLOW_REMOTE_MIGRATE=1 to override.`,
    );
    process.exit(1);
  }

  const options = {
    endpoint,
    region: process.env["S3_REGION"] ?? "us-east-1",
    accessKeyId: process.env["S3_ACCESS_KEY_ID"] ?? "comp-local",
    secretAccessKey: process.env["S3_SECRET_ACCESS_KEY"] ?? "comp-local-secret",
  };

  const result = await copyBucket(
    s3Bucket(new S3Client({ ...options, bucket: FROM_BUCKET })),
    s3Bucket(new S3Client({ ...options, bucket: TO_BUCKET })),
  );

  console.log(
    `rename:storage: copied ${result.copied} objects from ${FROM_BUCKET} to ${TO_BUCKET} (${result.skipped} already there)`,
  );
}
