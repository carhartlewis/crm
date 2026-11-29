import { staticHtml } from "./artifact-html.ts";
import { type ArtifactPage, artifactPages } from "./artifact-pages.ts";

self.addEventListener(
  "message",
  (
    event: MessageEvent<{
      data: string;
      ext: string;
      preview?: string;
      brand?: { name: string; logo: string | null };
    }>,
  ) => {
    try {
      const { data, ext, preview } = event.data;
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

      const media = new Map(
        Object.entries({
          html: "text/html",
          htm: "text/html",
          png: "image/png",
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          webp: "image/webp",
          gif: "image/gif",
          svg: "image/svg+xml",
          avif: "image/avif",
          mp3: "audio/mpeg",
          wav: "audio/wav",
          ogg: "audio/ogg",
          mp4: "video/mp4",
          webm: "video/webm",
          pdf: "application/pdf",
        }),
      );

      const type = media.get(ext) ?? "application/octet-stream";
      const blob = new Blob([bytes], { type });
      let pages: ArtifactPage[] = [];

      try {
        if (!preview && !media.get(ext)) pages = artifactPages(bytes, ext);
      } catch {
        /* Original stays downloadable. */
      }

      // HTML keeps its responsive screen layout, even when a print export is attached.
      const pdf =
        type !== "text/html" && preview
          ? new Blob([Uint8Array.from(atob(preview), (c) => c.charCodeAt(0))], {
              type: "application/pdf",
            })
          : undefined;

      const html =
        type === "text/html"
          ? staticHtml(new TextDecoder().decode(bytes), event.data.brand)
          : undefined;

      self.postMessage({ blob, pages, pdf, html }, { transfer: [] });
    } catch {
      self.postMessage({ error: "Could not read this artifact." }, { transfer: [] });
    }
  },
);
