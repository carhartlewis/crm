import { expect, test } from "bun:test";
import { fetchStoredFile, storedFileKind } from "./stored-file.ts";

/** What the stand-in `fetch` was called with. */
interface FetchCall {
  url?: string;
  init?: RequestInit;
}

const served = (response: Response, seen: FetchCall = {}): typeof fetch =>
  // SAFETY: the test stands in for `fetch`; the viewer calls it with a URL string and init only.
  (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.init = init;

    return response;
  }) as typeof fetch;

test("a PDF proof opens in the viewer with its bytes, fetched fresh with the session", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.7");
  const seen: FetchCall = {};

  const view = await fetchStoredFile(
    "/api/proofs/prf_1/file",
    served(
      new Response(bytes, {
        headers: { "content-type": "application/pdf", "content-disposition": "attachment" },
      }),
      seen,
    ),
  );

  expect(view.kind).toBe("pdf");
  expect(view.kind === "pdf" && new Uint8Array(await view.blob.arrayBuffer())).toEqual(bytes);
  expect(seen.url).toBe("/api/proofs/prf_1/file");
  expect(seen.init?.credentials).toBe("same-origin");
  // A revoked proof or a removed report must never show from a cache.
  expect(seen.init?.cache).toBe("no-store");
});

test("an image report shows as an image with its bytes", async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  const view = await fetchStoredFile(
    "/api/vendor-documents/vdc_1/file",
    served(new Response(bytes, { headers: { "content-type": "image/png" } })),
  );

  expect(view.kind).toBe("image");
  expect(view.kind === "image" && new Uint8Array(await view.blob.arrayBuffer())).toEqual(bytes);
  expect(storedFileKind("IMAGE/JPEG")).toBe("image");
});

test("a CSV or plain-text proof shows as text", async () => {
  const csv = await fetchStoredFile(
    "/api/proofs/prf_2/file",
    served(new Response("user,mfa\nada,on", { headers: { "content-type": "text/csv" } })),
  );

  expect(csv).toEqual({ kind: "text", text: "user,mfa\nada,on" });
  expect(storedFileKind("text/plain; charset=utf-8")).toBe("text");
});

test("a type the viewer cannot draw is offered as a download, never rendered", () => {
  expect(storedFileKind("text/html")).toBe("other");
  expect(storedFileKind("image/svg+xml")).toBe("other");
  expect(storedFileKind("application/zip")).toBe("other");
  expect(storedFileKind("")).toBe("other");
});

test("a refused file shows the API's message", async () => {
  const refused = served(
    Response.json({ _tag: "Unauthorized", message: "Not signed in" }, { status: 401 }),
  );

  await expect(fetchStoredFile("/api/proofs/prf_3/file", refused)).rejects.toThrow("Not signed in");
});

test("a failure with no message still says the file did not open", async () => {
  const broken = served(new Response("Bad gateway", { status: 502 }));

  await expect(fetchStoredFile("/api/proofs/prf_4/file", broken)).rejects.toThrow(
    "The file couldn't be opened",
  );
});
