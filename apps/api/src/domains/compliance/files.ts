import { sniffImageType } from "@comp/core/storage";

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
