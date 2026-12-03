import { createStorage, sniffImageType } from "@comp/core/storage";
import { S3Client } from "bun";
import { Option, Redacted } from "effect";

/**
 * Proof files, person check files and vendor reports (spec 12): stored under
 * `workspaces/<workspaceId>/…`, never under the public prefix, and served only by the API after a
 * membership check. At most 50 MB; PDF, PNG, JPEG, CSV and plain text, checked by their bytes.
 */

export const COMPLIANCE_FILE_BYTES = 50 * 1024 * 1024;

export interface StoredFile {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

export interface ComplianceFiles {
  put(key: string, file: StoredFile): Promise<void>;
  /** Null when there is no object at `key`. */
  read(key: string): Promise<StoredFile | null>;
}

export type FileKind = "evidence" | "person-checks" | "vendor-documents";

/** `workspaces/<workspaceId>/<kind>/<id>`. */
export const fileKey = (workspaceId: string, kind: FileKind, id: string) =>
  `workspaces/${workspaceId}/${kind}/${id}`;

const PDF = [0x25, 0x50, 0x44, 0x46];

const startsWith = (bytes: Uint8Array, signature: readonly number[]) =>
  signature.every((byte, index) => bytes[index] === byte);

function isText(bytes: Uint8Array) {
  if (bytes.includes(0)) return false;

  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    return true;
  } catch {
    return false;
  }
}

const extensionOf = (filename: string) => {
  const dot = filename.lastIndexOf(".");

  return dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
};

/**
 * The type of a compliance file when its bytes match its name: a PDF, a PNG or JPEG image, or
 * UTF-8 CSV or plain text. Null for anything else, so HTML, SVG and programs are never stored.
 */
export function complianceFileType(bytes: Uint8Array, filename: string): string | null {
  switch (extensionOf(filename)) {
    case "pdf":
      return startsWith(bytes, PDF) ? "application/pdf" : null;
    case "png":
      return sniffImageType(bytes) === "image/png" ? "image/png" : null;
    case "jpg":
    case "jpeg":
      return sniffImageType(bytes) === "image/jpeg" ? "image/jpeg" : null;
    case "csv":
      return isText(bytes) ? "text/csv" : null;
    case "txt":
    case "md":
      return isText(bytes) ? "text/plain" : null;
    default:
      return null;
  }
}

export type FileCheck =
  | { readonly ok: true; readonly file: StoredFile }
  | { readonly ok: false; readonly message: string };

/** A file sent as base64 (`ComplianceFile`), decoded and checked. */
export function decodeComplianceFile(input: {
  readonly filename: string;
  readonly data: string;
}): FileCheck {
  let bytes: Uint8Array;

  try {
    bytes = Uint8Array.fromBase64(input.data.replace(/^data:[^,]*,/, ""));
  } catch {
    return { ok: false, message: "The file is not valid base64." };
  }

  if (bytes.byteLength === 0) return { ok: false, message: "The file is empty." };

  if (bytes.byteLength > COMPLIANCE_FILE_BYTES) {
    return { ok: false, message: "Files are at most 50 MB." };
  }

  const contentType = complianceFileType(bytes, input.filename);

  if (!contentType) {
    return {
      ok: false,
      message: "Add a PDF, PNG, JPEG, CSV or text file whose contents match its name.",
    };
  }

  return { ok: true, file: { bytes, contentType } };
}

/** The hex SHA-256 of a file, as `vendor_document.sha256` keeps it. */
export function sha256Hex(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** In-memory files for tests. */
export function createMemoryComplianceFiles(): ComplianceFiles & {
  readonly keys: () => readonly string[];
} {
  const objects = new Map<string, StoredFile>();

  return {
    put: async (key, file) => {
      objects.set(key, { bytes: new Uint8Array(file.bytes), contentType: file.contentType });
    },
    read: async (key) => objects.get(key) ?? null,
    keys: () => [...objects.keys()],
  };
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
