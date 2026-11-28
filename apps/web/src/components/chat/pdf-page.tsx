import { useState, useRef } from "react";
import { useMountEffect } from "@crm/ui/hooks/use-mount-effect";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "worker:./pdf.worker.ts";

export function PdfPage({
  url,
  page,
  onCount,
}: {
  url: string;
  page: number;
  onCount: (count: number) => void;
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  useMountEffect(() => {
    let active = true;
    let destroy: (() => void) | undefined;

    async function open() {
      const pdf = await import("pdfjs-dist");

      if (!active) return;
      pdf.GlobalWorkerOptions.workerSrc = workerUrl;
      const task = pdf.getDocument({ url });
      destroy = () => void task.destroy();
      const document = await task.promise;

      if (active) {
        setDoc(document);
        onCount(document.numPages);
      }
    }

    void open().catch(() => {
      if (active) setError("PDF preview unavailable.");
    });

    return () => {
      active = false;
      destroy?.();
    };
  });

  return doc ? <Page key={page} doc={doc} page={page} /> : <p>{error || "Opening PDF…"}</p>;
}

function Page({ doc, page }: { doc: PDFDocumentProxy; page: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [text, setText] = useState("");
  useMountEffect(() => {
    let active = true;
    let cancel: (() => void) | undefined;

    async function open() {
      const p = await doc.getPage(page);
      const el = canvas.current;

      if (!active || !el) return;
      const native = p.getViewport({ scale: 1 });

      const viewport = p.getViewport({
        scale: Math.min(2, 1600 / Math.max(native.width, native.height)),
      });

      el.width = viewport.width;
      el.height = viewport.height;
      const task = p.render({ canvas: el, viewport });
      cancel = () => task.cancel();
      await task.promise;
      const content = await p.getTextContent();

      if (active) setText(content.items.map((i) => ("str" in i ? i.str : "")).join(" "));
    }

    void open().catch(() => {
      if (active) setText("Page preview unavailable.");
    });

    return () => {
      active = false;
      cancel?.();
    };
  });

  return (
    <>
      <canvas ref={canvas} aria-label={`Page ${page}`} className="max-w-full" />
      <details>
        <summary>Page text</summary>
        <p>{text}</p>
      </details>
    </>
  );
}
