import { ArtifactStatus } from "./artifact-status.tsx";
import { useState, useRef, useCallback, useEffectEvent } from "react";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "worker:./pdf.worker.ts";

export function PdfPage({
  file,
  page,
  onCount,
  onPage,
}: {
  file: Blob;
  page: number;
  onCount: (count: number) => void;
  onPage: (page: number) => void;
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  useMountEffect(() => {
    let active = true;
    let destroy: (() => void) | undefined;

    async function open() {
      const pdf = await import("pdfjs-dist");

      if (!active) return;
      pdf.GlobalWorkerOptions.workerSrc = new URL(
        workerUrl,
        workerUrl.startsWith("/") ? location.href : import.meta.url,
      ).href;
      const data = new Uint8Array(await file.arrayBuffer());

      if (!active) return;
      const task = pdf.getDocument({ data });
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

  return doc ? (
    <PageList doc={doc} page={page} onPage={onPage} />
  ) : (
    <ArtifactStatus message={error || undefined} />
  );
}

function PageList({
  doc,
  page,
  onPage,
}: {
  doc: PDFDocumentProxy;
  page: number;
  onPage: (page: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const observed = useRef(0);

  const position = useCallback(
    (node: HTMLDivElement | null) => {
      list.current = node;

      if (node && observed.current !== page) {
        observed.current = page;

        if (page > 1 || node.closest("article")?.scrollTop)
          node.children[page - 1]?.scrollIntoView({ block: "start" });
      }
    },
    [page],
  );

  const settled = useEffectEvent(() => {
    const node = list.current;
    const scroll = node?.closest("article");

    if (!node || !scroll) return;
    const box = scroll.getBoundingClientRect();

    const target = document
      .elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      ?.closest<HTMLElement>("[data-pdf-page]");

    const number = Number(target?.dataset.pdfPage);

    if (number && node.contains(target ?? null) && number !== observed.current) {
      observed.current = number;
      onPage(number);
    }
  });

  useMountEffect(() => {
    const scroll = list.current?.closest("article");
    scroll?.addEventListener("scrollend", settled);

    return () => scroll?.removeEventListener("scrollend", settled);
  });

  return (
    <div ref={position} className="grid gap-3">
      {Array.from({ length: doc.numPages }, (_, i) => (
        <PageSlot key={i + 1} doc={doc} page={i + 1} />
      ))}
    </div>
  );
}

function PageSlot({ doc, page }: { doc: PDFDocumentProxy; page: number }) {
  const [visible, setVisible] = useState(false);
  const [ratio, setRatio] = useState(8.5 / 11);

  const observe = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;

    const observer = new IntersectionObserver(
      ([entry]) => setVisible(Boolean(entry?.isIntersecting)),
      { root: node.closest("article"), rootMargin: "200px" },
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  return (
    <div ref={observe} data-pdf-page={page} style={{ aspectRatio: ratio }}>
      {visible && <Page doc={doc} page={page} onRatio={setRatio} />}
    </div>
  );
}

function Page({
  doc,
  page,
  onRatio,
}: {
  doc: PDFDocumentProxy;
  page: number;
  onRatio: (ratio: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  const [overlay, setOverlay] = useState<{
    width: number;
    height: number;
    runs: { text: string; transform: string; length: number; key: string }[];
  }>();

  const [error, setError] = useState("");
  useMountEffect(() => {
    let active = true;
    let cancel: (() => void) | undefined;

    async function open() {
      const p = await doc.getPage(page);
      const el = canvas.current;

      if (!active || !el) return;
      const native = p.getViewport({ scale: 1 });

      onRatio(native.width / native.height);

      const viewport = p.getViewport({
        scale: Math.min(2, 1600 / Math.max(native.width, native.height)),
      });

      el.width = viewport.width;
      el.height = viewport.height;
      const task = p.render({ canvas: el, viewport });
      cancel = () => task.cancel();
      await task.promise;
      const content = await p.getTextContent();

      if (!active) return;
      const { Util } = await import("pdfjs-dist");

      const runs = content.items.flatMap((item, index) => {
        if (!("str" in item) || !item.str.trim()) return [];
        const [a, b, c, d, e, f] = Util.transform(viewport.transform, item.transform);

        return [
          {
            text: item.str,
            key: `${item.transform.join(",")}-${index}`,
            transform: `matrix(${a} ${b} ${-c} ${-d} ${e} ${f})`,
            length: (item.width * viewport.scale) / (Math.hypot(a, b) || 1),
          },
        ];
      });

      if (active) setOverlay({ width: viewport.width, height: viewport.height, runs });
    }

    void open().catch(() => {
      if (active) setError("Page preview unavailable.");
    });

    return () => {
      active = false;
      cancel?.();
    };
  });

  return (
    <>
      <div className="relative w-full">
        <canvas ref={canvas} aria-label={`Page ${page}`} className="block h-auto w-full" />
        {overlay && (
          <svg
            viewBox={`0 0 ${overlay.width} ${overlay.height}`}
            className="absolute inset-0 size-full cursor-text select-text"
            aria-label="Selectable page text"
          >
            {overlay.runs.map((run) => (
              <text
                key={run.key}
                fontSize={1}
                fill="transparent"
                transform={run.transform}
                textLength={run.length}
                lengthAdjust="spacingAndGlyphs"
              >
                {run.text}
              </text>
            ))}
          </svg>
        )}
      </div>
      {error && <p>{error}</p>}
    </>
  );
}
