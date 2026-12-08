/**
 * A stored file the app shows itself. The API serves files as attachments with the member's
 * session cookie, so the app fetches them and shows them in its own viewer. A link that opens a
 * new window would leave the desktop app for a browser with no session.
 */
export type StoredFileView =
  | { readonly kind: "pdf"; readonly blob: Blob }
  | { readonly kind: "image"; readonly blob: Blob }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "other"; readonly blob: Blob };

/** The types a proof or vendor report can have that the viewer draws as an image. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The types the viewer shows as plain text. */
const TEXT_TYPES = new Set(["text/plain", "text/csv"]);

/** What the viewer does with a content type: its media type only, without parameters. */
export function storedFileKind(contentType: string): StoredFileView["kind"] {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (type === "application/pdf") return "pdf";

  if (IMAGE_TYPES.has(type)) return "image";

  if (TEXT_TYPES.has(type)) return "text";

  return "other";
}

/** Fetches a stored file with the member's session. A refusal throws the API's own message. */
export async function fetchStoredFile(
  url: string,
  fetcher: typeof fetch = fetch,
): Promise<StoredFileView> {
  const response = await fetcher(url, { credentials: "same-origin", cache: "no-store" });

  if (!response.ok) {
    const failure: { message?: unknown } = await response.json().catch(() => ({}));

    throw new Error(
      String(failure.message) === failure.message ? failure.message : "The file couldn't be opened",
    );
  }

  const kind = storedFileKind(response.headers.get("content-type") ?? "");

  if (kind === "text") return { kind, text: await response.text() };

  return { kind, blob: await response.blob() };
}
