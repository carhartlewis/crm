import { useState, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { useHotkeys } from "react-hotkeys-hook";
import { Button } from "@crm/ui/components/button";
import { Input } from "@crm/ui/components/input";
import { useMountEffect } from "@crm/ui/hooks/use-mount-effect";
import workerUrl from "worker:./artifact.worker.ts";
import type { Artifact } from "./artifact.ts";
import { ArtifactText } from "./artifact-text.tsx";
import { PdfPage } from "./pdf-page.tsx";

interface Preview {
  url: string;
  type: string;
  pages: string[];
}

export default function ArtifactViewer({
  artifact,
  page,
  onPage,
  onClose,
  onAsk,
}: {
  artifact: Artifact;
  page: number;
  onPage: (p: number) => void;
  onClose: () => void;
  onAsk: (text: string) => Promise<void>;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [pdfCount, setPdfCount] = useState(1);
  const [quote, setQuote] = useState("");
  const [comment, setComment] = useState("");
  const ext = artifact.path.split(".").at(-1)?.toLowerCase() ?? "";
  const article = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const count =
    preview?.type === "application/pdf" ? pdfCount : Math.max(1, preview?.pages.length ?? 1);

  const current = Math.min(count, Math.max(1, page));

  function go(n: number) {
    setQuote("");
    onPage(Math.max(1, Math.min(n, count)));
  }

  useHotkeys("escape", onClose, {}, [onClose]);
  useHotkeys("alt+right", () => go(current + 1), { preventDefault: true }, [
    current,
    count,
    onPage,
  ]);
  useHotkeys("alt+left", () => go(current - 1), { preventDefault: true }, [current, count, onPage]);
  useHotkeys("alt+m", () => field.current?.focus(), { preventDefault: true });
  useMountEffect(() => {
    const worker = new Worker(workerUrl, { type: "module" });
    let url: string | undefined;
    worker.addEventListener(
      "message",
      (event: MessageEvent<{ blob: Blob; pages: string[]; error?: string }>) => {
        if (event.data.error) {
          setError(event.data.error);

          return;
        }

        url = URL.createObjectURL(event.data.blob);
        setPreview({ url, type: event.data.blob.type, pages: event.data.pages });
      },
    );
    worker.addEventListener("error", () => setError("The file preview could not start."));
    worker.postMessage(
      {
        data: artifact.data,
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
      )
        setQuote(sel.toString().slice(0, 4000));
    }

    document.addEventListener("selectionchange", capture);

    return () => {
      worker.terminate();

      if (url) URL.revokeObjectURL(url);
      document.removeEventListener("selectionchange", capture);
    };
  });

  const edit = useMutation({
    mutationFn: () =>
      onAsk(
        `Edit artifact ${JSON.stringify(artifact.path)} (revision ${artifact.id}, page ${current}).\n${quote ? `Selected text: ${JSON.stringify(quote)}\n` : ""}Requested change: ${comment.trim()}`,
      ),
    onSuccess: () => {
      setComment("");
      setQuote("");
    },
  });

  return (
    <>
      <article
        ref={article}
        className="min-h-0 flex-1 overflow-auto p-5 select-text"
        aria-label={artifact.title}
      >
        {error || (!preview && "Opening file…")}
        {preview &&
          (preview.type.startsWith("image/") ? (
            <img src={preview.url} alt={artifact.title} className="mx-auto max-w-full" />
          ) : preview.type.startsWith("video/") ? (
            /* oxlint-disable-next-line jsx-a11y/media-has-caption -- plays the original file, including its embedded tracks. */
            <video controls src={preview.url} aria-label={artifact.title} />
          ) : preview.type.startsWith("audio/") ? (
            /* oxlint-disable-next-line jsx-a11y/media-has-caption -- plays the original audio file. */
            <audio controls src={preview.url} aria-label={artifact.title} />
          ) : preview.type === "application/pdf" ? (
            <PdfPage url={preview.url} page={current} onCount={setPdfCount} />
          ) : preview.pages.length ? (
            <ArtifactText ext={ext} text={preview.pages[current - 1] ?? ""} />
          ) : (
            <p>Download this file to open it.</p>
          ))}
      </article>
      <footer className="flex flex-col gap-2 border-t p-3">
        <div className="flex items-center gap-2">
          {preview && (
            <a
              download={artifact.path.split("/").at(-1)}
              href={preview.url}
              className="mr-auto text-sm underline"
            >
              Download
            </a>
          )}
          {count > 1 && (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={current === 1}
                onClick={() => go(current - 1)}
              >
                Previous
              </Button>
              <span className="text-xs">
                {current} / {count}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={current === count}
                onClick={() => go(current + 1)}
              >
                Next
              </Button>
            </>
          )}
        </div>
        {quote && <blockquote className="truncate border-l pl-2 text-xs">{quote}</blockquote>}
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();

            if (comment.trim() && !edit.isPending) edit.mutate();
          }}
        >
          <Input
            ref={field}
            aria-label="Edit request"
            placeholder={quote ? "Comment on selection" : "Ask for an edit"}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <Button size="sm" type="submit" loading={edit.isPending} disabled={!comment.trim()}>
            Send
          </Button>
        </form>
      </footer>
    </>
  );
}
