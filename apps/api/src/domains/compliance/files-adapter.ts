import { createStorage } from "@comp/core/storage";
import { S3Client } from "bun";
import { Option, Redacted } from "effect";
import type { StoredFile } from "./files.ts";

/**
 * The private file stores (spec 12): S3 and Vercel Blob in the app, memory in tests. Their calls
 * are Promises: only the Postgres adapters call them, inside their transactions.
 */
export interface ComplianceFiles {
  put(key: string, file: StoredFile): Promise<void>;
  /** Null when there is no object at `key`. */
  read(key: string): Promise<StoredFile | null>;
}

export interface S3FileOptions {
  readonly bucket: string;
  readonly endpoint?: string;
  readonly region: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
}

/** Private S3 objects: the bucket policy makes only `public/` anonymously readable. */
export function createS3ComplianceFiles(options: S3FileOptions): ComplianceFiles {
  const client = new S3Client({ ...options });

  return {
    put: async (key, file) => {
      await client.write(key, file.bytes, { type: file.contentType });
    },
    read: async (key) => {
      const object = client.file(key);

      if (!(await object.exists())) return null;

      const stat = await object.stat();

      return { bytes: await object.bytes(), contentType: stat.type };
    },
  };
}

/**
 * Vercel Blob. Its store serves every object at an unguessable URL: record ids are random, and the
 * API reads the object back by that URL.
 */
export function createBlobComplianceFiles(token: string): ComplianceFiles {
  const store = /^vercel_blob_rw_([a-z0-9]+)_/i.exec(token)?.[1]?.toLowerCase() ?? "";
  const base = `https://${store}.public.blob.vercel-storage.com/`;

  const storage = createStorage({ driver: "vercel-blob", token });

  return {
    put: async (key, file) => {
      await storage.put(key, file.bytes, { contentType: file.contentType });
    },
    read: async (key) => {
      const response = await fetch(`${base}${key}`);

      if (!response.ok) return null;

      return {
        bytes: new Uint8Array(await response.arrayBuffer()),
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
      };
    },
  };
}

/**
 * The private file store of this server: Vercel Blob when its token is set (an empty token, a
 * blank line copied from .env.example, means not set), otherwise the S3-compatible store.
 */
export function complianceFilesOf(config: {
  readonly blobToken: Option.Option<Redacted.Redacted<string>>;
  readonly s3: {
    readonly bucket: string;
    readonly endpoint: string;
    readonly region: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: Redacted.Redacted<string>;
  };
}): ComplianceFiles {
  const token = Option.filter(config.blobToken, (value) => Redacted.value(value) !== "");

  return Option.match(token, {
    onSome: (value) => createBlobComplianceFiles(Redacted.value(value)),
    onNone: () =>
      createS3ComplianceFiles({
        bucket: config.s3.bucket,
        endpoint: config.s3.endpoint,
        region: config.s3.region,
        accessKeyId: config.s3.accessKeyId,
        secretAccessKey: Redacted.value(config.s3.secretAccessKey),
      }),
  });
}

/** In-memory files for tests. */
export function createMemoryComplianceFiles(): ComplianceFiles & {
  readonly keys: () => readonly string[];
} {
  const objects = new Map<string, StoredFile>();

  return {
    put: (key, file) => {
      objects.set(key, { bytes: new Uint8Array(file.bytes), contentType: file.contentType });

      return Promise.resolve();
    },
    read: (key) => Promise.resolve(objects.get(key) ?? null),
    keys: () => [...objects.keys()],
  };
}
