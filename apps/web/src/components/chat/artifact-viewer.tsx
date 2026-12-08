import { ArtifactStatus } from "./artifact-status.tsx";
import type { ArtifactPage } from "./artifact-pages.ts";
import { useState, useRef, type ReactNode } from "react";
import { carbonIcon } from "@comp/ui/components/icon";
import download from "@carbon/icons/es/download/16.js";
import previous from "@carbon/icons/es/chevron--left/16.js";
import next from "@carbon/icons/es/chevron--right/16.js";
import comment from "@carbon/icons/es/chat/16.js";
import { useHotkeys } from "react-hotkeys-hook";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@comp/ui/components/dropdown-menu";
import more from "@carbon/icons/es/overflow-menu--horizontal/16.js";
import { Button } from "@comp/ui/components/button";

import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import workerUrl from "worker:./artifact.worker.ts";
import type { Artifact } from "./artifact.ts";
import { HtmlPreview } from "./artifact-html-preview.tsx";
import { ArtifactText } from "./artifact-text.tsx";
import { PdfPage } from "./pdf-page.tsx";

const Download = carbonIcon(download),
  Previous = carbonIcon(previous),
  Next = carbonIcon(next),
  Comment = carbonIcon(comment);

const More = carbonIcon(more);
const ZOOM_LEVELS = [75, 100, 125, 150, 200];

interface Preview {
  html: string | undefined;
  url: string;
  type: string;
  document: Blob;
  pages: ArtifactPage[];
}

export default function ArtifactViewer({
  brand,
  artifact,
  page,
  onPage,
  onClose,
  onComment,
  tabs,
  controls,
}: {
  brand?: { name: string; logo: string | null } | undefined;
  artifact: Artifact;
  page: number;
  onPage: (p: number) => void;
  onClose: () => void;
  /** Asks the agent about the selection; absent for a reader, who can't (ADR 0066). */
  onComment?: ((quote: string, page: number) => void) | undefined;
  tabs: ReactNode;
  controls: ReactNode;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [pdfCount, setPdfCount] = useState(1);
  const [quote, setQuote] = useState("");
  const [zoom, setZoom] = useState(100);
  const ext = artifact.path.split(".").at(-1)?.toLowerCase() ?? "";
  const article = useRef<HTMLElement>(null);

  const count =
    preview?.type === "application/pdf" ? pdfCount : Math.max(1, preview?.pages.length ?? 1);

  const current = Math.min(count, Math.max(1, page));

  const selectedPage = useRef<number | undefined>(undefined);

  function go(n: number) {
    selectedPage.current = undefined;
    setQuote("");

    if (preview?.type !== "application/pdf") article.current?.scrollTo(0, 0);
    onPage(Math.max(1, Math.min(n, count)));
  }

  useHotkeys("escape", onClose, {}, [onClose]);
  useHotkeys("alt+right", () => go(current + 1), { preventDefault: true }, [
    current,
    count,
    onPage,
  ]);
  useHotkeys("alt+left", () => go(current - 1), { preventDefault: true }, [current, count, onPage]);
  useHotkeys(
    "alt+m",
    () => onComment?.(quote, quote ? (selectedPage.current ?? current) : current),
    { preventDefault: true, enabled: onComment !== undefined },
    [onComment, quote, current],
  );
  useMountEffect(() => {
    const worker = new Worker(
      new URL(workerUrl, workerUrl.startsWith("/") ? location.href : import.meta.url),
      { type: "module" },
    );

    let url: string | undefined;

    worker.addEventListener(
      "message",
      (
        event: MessageEvent<{
          blob: Blob;
          pdf?: Blob;
          html?: string;
          pages: ArtifactPage[];
          error?: string;
        }>,
      ) => {
        if (event.data.error) {
          setError(event.data.error);

          return;
        }

        url = URL.createObjectURL(event.data.blob);

        setPreview({
          url,
          html: event.data.html,
          document: event.data.pdf ?? event.data.blob,
          type: event.data.pdf?.type ?? event.data.blob.type,
          pages: event.data.pages,
        });
      },
    );
    worker.addEventListener("error", () => setError("The file preview could not start."));
    worker.postMessage(
      {
        brand: brand && { name: brand.name, logo: brand.logo },
        data: artifact.data,
        preview: artifact.preview,
        ext,
      },
      [],
    );

    function capture() {
      const sel = window.getSelection();

      if (
        sel &&
        !sel.isCollapsed &&
        article.current?.contains(sel.anchorNode) &&
        article.current.contains(sel.focusNode)
      ) {
        const anchor = sel.anchorNode;
        const element = anchor instanceof Element ? anchor : anchor?.parentElement;
        selectedPage.current =
          Number(element?.closest<HTMLElement>("[data-pdf-page]")?.dataset.pdfPage) || undefined;
        setQuote(sel.toString().slice(0, 4000));
      }
    }

    document.addEventListener("selectionchange", capture);

    return () => {
      worker.terminate();

      if (url) URL.revokeObjectURL(url);

      document.removeEventListener("selectionchange", capture);
    };
  });

  const content =
    preview &&
    (preview.html && preview.type === "text/html" ? (
      <HtmlPreview
        title={artifact.title}
        html={preview.html}
        onQuote={setQuote}
        onClose={onClose}
        onComment={onComment && ((text) => onComment(text, current))}
      />
    ) : preview.type.startsWith("image/") ? (
      <img src={preview.url} alt={artifact.title} className="mx-auto max-w-full" />
    ) : preview.type.startsWith("video/") ? (
      /* oxlint-disable-next-line jsx-a11y/media-has-caption -- plays the original file, including its embedded tracks. */
      <video controls src={preview.url} aria-label={artifact.title} />
    ) : preview.type.startsWith("audio/") ? (
      /* oxlint-disable-next-line jsx-a11y/media-has-caption -- plays the original audio file. */
      <audio controls src={preview.url} aria-label={artifact.title} />
    ) : preview.type === "application/pdf" ? (
      <PdfPage file={preview.document} page={current} onCount={setPdfCount} onPage={onPage} />
    ) : preview.pages.length ? (
      <ArtifactText ext={ext} text={preview.pages[current - 1] ?? ""} />
    ) : (
      <p>Download this file to open it.</p>
    ));

  return (
    <>
      <header className="flex h-10 shrink-0 items-center gap-1 border-b bg-muted/30 px-2 select-none">
        {tabs}
        {quote && onComment && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Comment in chat"
            title="Comment in chat (Alt+M)"
            onClick={() => onComment(quote, quote ? (selectedPage.current ?? current) : current)}
          >
            <Comment />
          </Button>
        )}
        <div className="hidden @xl/artifact:block">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="sm" aria-label="Preview zoom">
                  {zoom}%
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={zoom} onValueChange={setZoom}>
                {ZOOM_LEVELS.map((n) => (
                  <DropdownMenuRadioItem key={n} value={n}>
                    {n}%
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {preview && (
          <div className="hidden @xl/artifact:block">
            <Button
              nativeButton={false}
              render={
                <a
                  aria-label="Download file"
                  href={preview.url}
                  download={artifact.path.split("/").at(-1)}
                />
              }
              size="icon-sm"
              variant="ghost"
              title="Download file"
              aria-label="Download file"
            >
              <Download />
            </Button>
          </div>
        )}
        <div className="@xl/artifact:hidden">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Artifact options"
                  title="Artifact options"
                >
                  <More />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Zoom · {zoom}%</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {ZOOM_LEVELS.map((n) => (
                    <DropdownMenuItem key={n} onClick={() => setZoom(n)}>
                      {n}%
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              {preview && (
                <DropdownMenuItem
                  onClick={() => {
                    const link = document.createElement("a");
                    link.href = preview.url;
                    link.download = artifact.path.split("/").at(-1) ?? artifact.title;
                    link.click();
                  }}
                >
                  Download file
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {controls}
      </header>
      <article
        ref={article}
        className={
          preview?.html
            ? "min-h-0 flex-1 overflow-hidden select-text"
            : "min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain select-text"
        }
        style={{ zoom: zoom / 100 }}
        aria-label={artifact.title}
      >
        {!preview ? (
          <ArtifactStatus message={error || undefined} />
        ) : preview.html ? (
          content
        ) : (
          <div className="p-2 @xl/artifact:p-5">{content}</div>
        )}
      </article>
      {preview?.type !== "application/pdf" && count > 1 && (
        <nav
          aria-label="Artifact pages"
          className="flex shrink-0 items-center justify-center gap-2 py-1"
        >
          <Button
            size="icon-xs"
            variant="ghost"
            title="Previous page (Alt+Left)"
            aria-label="Previous page"
            disabled={current === 1}
            onClick={() => go(current - 1)}
          >
            <Previous />
          </Button>
          <span className="text-xs tabular-nums text-muted-foreground">
            {current} / {count}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            title="Next page (Alt+Right)"
            aria-label="Next page"
            disabled={current === count}
            onClick={() => go(current + 1)}
          >
            <Next />
          </Button>
        </nav>
      )}
    </>
  );
}
