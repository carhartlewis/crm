import { artifactPages } from "./artifact-pages.ts";

self.addEventListener("message", (event: MessageEvent<{ data: string; ext: string }>) => {
  try {
    const { data, ext } = event.data;
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

    const media = new Map(
      Object.entries({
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
    let pages: string[] = [];

    try {
      if (!media.get(ext)) pages = artifactPages(bytes, ext);
    } catch {
      /* Original stays downloadable. */
    }

    self.postMessage({ blob, pages }, { transfer: [] });
  } catch {
    self.postMessage({ error: "Could not read this artifact." }, { transfer: [] });
  }
});
