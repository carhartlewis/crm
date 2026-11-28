import checkmark from "@carbon/icons/es/checkmark/16.js";
import recentlyViewed from "@carbon/icons/es/recently-viewed/16.js";
import { useState } from "react";
import { Button } from "../../components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/empty";
import { Icon } from "../../components/icon";
import { Skeleton } from "../../components/skeleton";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/sheet";
import { ConfirmDialog } from "../confirm-dialog";
import { FormattedDate } from "../formatted-date";
import { WORKFLOW_COPY } from "./copy";

// The published versions of one workflow in a right Sheet (spec 8.7), adapted
// from comp-neo's workflow-versions-sheet.tsx. Restore to draft asks first.
// Restoring changes only the draft; nothing goes live until the next publish.
// The app owns `?versions=1` and runs the restore through `useMutation`.

/** One published version. */
export type WorkflowVersionItem = {
  id: string;
  revision: number;
  /** An ISO time. */
  publishedAt: string;
  /** Where the version came from, in words: "Published by Ana", "Preset v3". */
  source: string;
  /** This version is the one that runs. */
  active: boolean;
  /** The "What changed" note. */
  note?: string;
};

export function VersionsSheet({
  versions,
  open,
  onOpenChange,
  onRestore,
  restoring = false,
  restoreError,
  canRestore = true,
  loading = false,
  loadError,
}: {
  /** Newest first. */
  versions: readonly WorkflowVersionItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Restores the version into the draft. When it returns a promise, the dialog
   * closes once it resolves, and stays open when it rejects.
   */
  onRestore: (versionId: string) => Promise<void> | void;
  restoring?: boolean;
  restoreError?: string;
  /** Members who cannot edit the workflow see no Restore buttons. */
  canRestore?: boolean;
  /** The list is still loading: rows of placeholders, not "No versions yet". */
  loading?: boolean;
  /** Why the list did not load. */
  loadError?: string;
}) {
  const [target, setTarget] = useState<WorkflowVersionItem | null>(null);

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent data-slot="workflow-versions-sheet">
        <SheetHeader>
          <SheetTitle>{WORKFLOW_COPY.versionsTitle}</SheetTitle>
          <SheetDescription>{WORKFLOW_COPY.versionsDescription}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {loading ? (
            <ul aria-busy className="flex flex-col divide-y" data-slot="workflow-versions-loading">
              {[0, 1, 2].map((row) => (
                <li className="flex flex-col gap-1.5 py-3" key={row}>
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-3 w-48" />
                </li>
              ))}
            </ul>
          ) : loadError ? (
            <p className="py-3 text-sm text-pretty text-foreground" role="alert">
              {loadError}
            </p>
          ) : versions.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Icon icon={recentlyViewed} />
                </EmptyMedia>
                <EmptyTitle>{WORKFLOW_COPY.noVersionsTitle}</EmptyTitle>
                <EmptyDescription>{WORKFLOW_COPY.noVersionsDescription}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col divide-y" data-slot="workflow-versions-list">
              {versions.map((version) => (
                <li className="flex items-center gap-3 py-3" key={version.id}>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-medium select-text">
                        {WORKFLOW_COPY.version(version.revision)}
                      </h3>
                      {version.active ? (
                        <span className="flex items-center gap-1 text-xs text-foreground">
                          <Icon icon={checkmark} className="size-3.5" />
                          {WORKFLOW_COPY.active}
                        </span>
                      ) : null}
                    </div>
                    <p className="truncate text-label text-muted-foreground select-text">
                      {version.source} · <FormattedDate value={version.publishedAt} />
                    </p>
                    {version.note ? (
                      <p className="text-label text-pretty text-muted-foreground select-text">
                        {version.note}
                      </p>
                    ) : null}
                  </div>
                  {canRestore ? (
                    <Button
                      disabled={restoring}
                      onClick={() => setTarget(version)}
                      size="sm"
                      variant="outline"
                    >
                      {WORKFLOW_COPY.restore}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </SheetContent>
      <ConfirmDialog
        confirmLabel={WORKFLOW_COPY.restore}
        description={WORKFLOW_COPY.restoreDescription}
        error={restoreError}
        keepLabel={WORKFLOW_COPY.cancel}
        onConfirm={() => {
          if (!target) return;

          const done = onRestore(target.id);

          // A failed restore keeps the dialog open; the app shows why through `restoreError`.
          if (done)
            void done.then(
              () => setTarget(null),
              () => {},
            );
          else setTarget(null);
        }}
        onOpenChange={(next) => {
          if (!next) setTarget(null);
        }}
        open={target !== null}
        pending={restoring}
        title={target ? WORKFLOW_COPY.restoreTitle(target.revision) : WORKFLOW_COPY.versionsTitle}
      />
    </Sheet>
  );
}
