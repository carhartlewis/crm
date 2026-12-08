import download16 from "@carbon/icons/es/download/16.js";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import {
  AdaptiveSheet,
  AdaptiveSheetContent,
  AdaptiveSheetHeader,
  AdaptiveSheetTitle,
} from "@comp/ui/patterns/adaptive-sheet";
import { useQuery } from "@tanstack/react-query";
import { fetchStoredFile } from "../../lib/stored-file.ts";
import { ArtifactStatus } from "../chat/artifact-status.tsx";
import { PdfPage } from "../chat/pdf-page.tsx";

const DownloadIcon = carbonIcon(download16);

/** A stored file the viewer opens: its API link and the name it shows under. */
export interface ViewedFile {
  readonly url: string;
  readonly title: string;
}

/**
 * Shows a stored file (a proof, a vendor report) in the app, over the sheet it opened from. The
 * file is fetched with the member's session: a PDF, an image or text shows here, anything else
 * downloads. It never opens a new window, which in the desktop app is a browser with no session.
 */
export function FileViewer({ file, onClose }: { file: ViewedFile; onClose: () => void }) {
  const view = useQuery({
    queryKey: ["stored-file", file.url],
    queryFn: () => fetchStoredFile(file.url),
    // One fetch per open: files are `no-store`, so closing drops the bytes and the next open
    // fetches again. A refetch on focus would download the whole file again for nothing.
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  return (
    <AdaptiveSheet onOpenChange={(open) => (open ? undefined : onClose())} open size="wide">
      <AdaptiveSheetContent>
        <AdaptiveSheetHeader>
          <div className="flex items-start gap-2 pr-8">
            <div className="min-w-0 flex-1">
              <AdaptiveSheetTitle>{file.title}</AdaptiveSheetTitle>
            </div>
            <Button
              nativeButton={false}
              render={<a aria-label="Download file" download href={file.url} />}
              size="icon-sm"
              title="Download file"
              variant="ghost"
            >
              <DownloadIcon />
            </Button>
          </div>
        </AdaptiveSheetHeader>
        <article className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 select-text">
          {view.data ? (
            view.data.kind === "pdf" ? (
              <PdfPage
                file={view.data.blob}
                onCount={() => undefined}
                onPage={() => undefined}
                page={1}
              />
            ) : view.data.kind === "image" ? (
              <ImageFile blob={view.data.blob} title={file.title} />
            ) : view.data.kind === "text" ? (
              <pre className="font-mono text-xs whitespace-pre-wrap break-words">
                {view.data.text}
              </pre>
            ) : (
              <ArtifactStatus message="This file can't be shown here. Download it to open it." />
            )
          ) : (
            <ArtifactStatus message={view.error?.message} />
          )}
        </article>
      </AdaptiveSheetContent>
    </AdaptiveSheet>
  );
}

/**
 * An image file from its bytes. The ref makes and releases its object URL together, so every
 * mount (StrictMode mounts twice) shows a URL that is still live.
 */
function ImageFile({ blob, title }: { blob: Blob; title: string }) {
  return (
    <img
      alt={title}
      className="mx-auto max-w-full"
      ref={(image) => {
        if (!image) return;
        const url = URL.createObjectURL(blob);
        image.src = url;

        return () => URL.revokeObjectURL(url);
      }}
    />
  );
}
