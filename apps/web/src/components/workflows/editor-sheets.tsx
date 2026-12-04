import { useWorkspaceMembers } from "../../lib/workspace-directory.ts";
import { Button } from "@comp/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@comp/ui/components/field";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@comp/ui/components/sheet";
import { Skeleton } from "@comp/ui/components/skeleton";
import { Textarea } from "@comp/ui/components/textarea";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { PublishDialog } from "@comp/ui/patterns/workflow/publish-dialog";
import type { WorkflowView } from "@comp/ui/patterns/workflow/types";
import { VersionsSheet } from "@comp/ui/patterns/workflow/versions-sheet";
import { WHAT_CHANGED_MAX, whatChangedProblem } from "@comp/workflows/rules";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { eq, useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  publishWorkflowMutation,
  resetWorkflowMutation,
  restoreVersionMutation,
  setWorkflowStatusMutation,
  type WorkflowTarget,
  workflowVersionsCollection,
} from "../../lib/synced-workflows.ts";
import { checkPauseWarning } from "../../lib/check-warnings.ts";
import { compareQuery } from "../../lib/workflows.ts";
import {
  type EditorWorkflow,
  publishSummary,
  versionEntries,
  versionItems,
} from "./editor-model.ts";

interface OpenProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Versions (`?versions=1`, spec 8.7): restore one to the draft, after a confirm. The versions are
 * synced, so a publish in another tab or by the agent lists at once; publishers' names come from
 * the workspace's members.
 */
export function EditorVersions({
  target,
  activeVersionId,
  canRestore,
  open,
  onOpenChange,
}: OpenProps & { target: WorkflowTarget; activeVersionId: string | null; canRestore: boolean }) {
  const versions = useLiveQuery({
    query: (q) =>
      q
        .from({ version: workflowVersionsCollection(target.workspaceId) })
        .where(({ version }) => eq(version.workflow_id, target.id)),
  });

  const members = useWorkspaceMembers(target.workspaceId);

  const nameOf = (userId: string) =>
    members.find((member) => member.userId === userId)?.user.name ?? null;

  const entries = versionEntries(
    versions.data ?? [],
    { id: target.id, active_version_id: activeVersionId },
    nameOf,
  );

  const restore = useMutation({
    ...restoreVersionMutation,
    onSuccess: () => {
      toast.success("The version is the draft now. Publish it to make it run.");
      onOpenChange(false);
    },
  });

  return (
    <VersionsSheet
      versions={versionItems(entries)}
      loading={!versions.isReady && !versions.isLoadingError}
      loadError={versions.isLoadingError ? "The versions couldn't load." : undefined}
      open={open}
      onOpenChange={(next) => {
        // A failed restore's reason belongs to that visit.
        if (!next) restore.reset();

        onOpenChange(next);
      }}
      canRestore={canRestore}
      restoring={restore.isPending}
      restoreError={restore.error?.message}
      onRestore={async (versionId) => {
        await restore.mutateAsync({ ...target, versionId });
      }}
    />
  );
}

const STEP_STATUS_WORDS = new Map([
  ["added", "Added"],
  ["removed", "Removed"],
  ["changed", "Changed"],
  ["same", "Same"],
]);

/**
 * Compare (`?compare=1`, spec 8.7): a system workflow's draft against its preset, as a line diff
 * that never syncs. Owners and admins can reset it to the preset from the footer.
 */
export function EditorCompare({
  target,
  revision,
  canReset,
  onReset,
  open,
  onOpenChange,
}: OpenProps & {
  target: WorkflowTarget;
  /** The synced draft revision: a draft write compares again. */
  revision: number;
  canReset: boolean;
  onReset: () => void;
}) {
  const compare = useQuery({
    ...compareQuery(target.userId, target.workspaceId, target.id, "draft", revision),
    enabled: open,
    placeholderData: (previous) => previous,
  });

  const data = compare.data;

  const changed = [
    ...(data?.triggersChanged ? ["How it starts changed."] : []),
    ...(data?.manualChanged ? ["The manual input changed."] : []),
    ...(data?.edgesChanged ? ["The order of the steps changed."] : []),
  ];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Compare with the preset</SheetTitle>
          <SheetDescription>
            {data
              ? `Your draft against version ${data.presetVersion} of the preset.`
              : "Your draft against the preset."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
          {compare.isPending ? (
            <Skeleton className="h-40 w-full" />
          ) : compare.isError ? (
            <p className="text-sm text-pretty text-foreground" role="alert">
              {compare.error.message}
            </p>
          ) : data?.same ? (
            <p className="text-sm text-pretty text-muted-foreground">
              Your draft is the same as the preset.
            </p>
          ) : (
            <>
              {changed.map((line) => (
                <p key={line} className="text-sm text-pretty">
                  {line}
                </p>
              ))}
              {data?.steps
                .filter((step) => step.status !== "same" || step.settingsChanged)
                .map((step) => (
                  <section key={step.key} className="flex min-w-0 flex-col gap-2">
                    <h3 className="flex min-w-0 items-center gap-2 text-sm">
                      <span className="truncate font-medium select-text">{step.name}</span>
                      <span className="shrink-0 text-muted-foreground">
                        {STEP_STATUS_WORDS.get(step.status) ?? step.status}
                        {step.settingsChanged ? " · Settings changed" : ""}
                      </span>
                    </h3>
                    {step.codeDiff ? (
                      <pre className="max-h-72 overflow-auto rounded-md bg-muted px-3 py-2.5 font-mono text-xs select-text">
                        {step.codeDiff}
                      </pre>
                    ) : null}
                  </section>
                ))}
            </>
          )}
        </div>
        {canReset && (
          <SheetFooter>
            <Button variant="outline" onClick={onReset}>
              Reset to default
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Reset to default, after a confirm (owners and admins; spec 8.7, 10.5). */
export function ResetConfirm({
  target,
  check = false,
  open,
  onOpenChange,
  onDone,
}: OpenProps & {
  target: WorkflowTarget;
  /** A check keeps its built-in step and loses the steps added after it. */
  check?: boolean;
  onDone: () => void;
}) {
  const reset = useMutation({
    ...resetWorkflowMutation,
    onSuccess: () => {
      toast.success("The workflow is back to its default.");
      onOpenChange(false);
      onDone();
    },
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset.reset();

        onOpenChange(next);
      }}
      title="Reset to default?"
      description={
        check
          ? "The steps added after the check are removed. The check keeps running. Your changes stay in Versions."
          : "The preset becomes the draft and the active version. Your changes stay in Versions."
      }
      confirmLabel="Reset to default"
      pending={reset.isPending}
      error={reset.error?.message}
      onConfirm={() => reset.mutate(target)}
    />
  );
}

/**
 * Pause a system check, after its warning (spec 10.3): its evidence, tasks or claims stop for the
 * workspace until it resumes. What happens meanwhile waits and runs on resume.
 */
export function PauseCheckConfirm({
  target,
  name,
  presetKey,
  open,
  onOpenChange,
}: OpenProps & { target: WorkflowTarget; name: string; presetKey: string | null }) {
  const pause = useMutation({
    ...setWorkflowStatusMutation,
    onSuccess: () => onOpenChange(false),
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) pause.reset();

        onOpenChange(next);
      }}
      title={`Pause ${name}?`}
      description={
        checkPauseWarning(presetKey) ?? "It stops for this workspace until you resume it."
      }
      confirmLabel="Pause check"
      pending={pause.isPending}
      error={pause.error?.message}
      onConfirm={() => pause.mutate({ ...target, action: "pause" })}
    >
      <p className="text-sm text-pretty text-muted-foreground">
        What happens while it is paused waits, and runs when you resume it.
      </p>
    </ConfirmDialog>
  );
}

/** Archive, after a confirm: an archived workflow no longer runs. */
export function ArchiveConfirm({
  target,
  open,
  onOpenChange,
}: OpenProps & { target: WorkflowTarget }) {
  const archive = useMutation({
    ...setWorkflowStatusMutation,
    onSuccess: () => onOpenChange(false),
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) archive.reset();

        onOpenChange(next);
      }}
      title="Archive this workflow?"
      description="It stops running. Its runs and versions stay."
      confirmLabel="Archive workflow"
      pending={archive.isPending}
      error={archive.error?.message}
      onConfirm={() => archive.mutate({ ...target, action: "archive" })}
    />
  );
}

/** The "What changed" field's error waits for intent: a change or a submit. */
function shownError(
  meta: { isTouched: boolean; isDirty: boolean; errors: readonly unknown[] },
  submitted: boolean,
) {
  return meta.isTouched && (meta.isDirty || submitted) ? meta.errors.find(Boolean) : undefined;
}

/**
 * Publish (spec 8.7): the summary, what must be fixed first, and the "What changed" note. ⌘Enter
 * submits (the app's submit shortcut). The dialog closes when the publish has synced back.
 */
export function EditorPublish({
  target,
  workflow,
  view,
  open,
  onOpenChange,
}: OpenProps & { target: WorkflowTarget; workflow: EditorWorkflow; view: WorkflowView }) {
  const publish = useMutation({
    ...publishWorkflowMutation,
    onSuccess: (revision) => {
      toast.success(`Version ${revision} is live.`);
      onOpenChange(false);
    },
  });

  const form = useForm({
    defaultValues: { note: "" },
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      // The draft the member reviewed: a change since (by the agent or a teammate) is refused.
      // Revision 0 is a row without a synced draft yet, which the API cannot compare.
      await publish.mutateAsync({
        ...target,
        note: value.note.trim(),
        draftRevision: workflow.draftRevision > 0 ? workflow.draftRevision : undefined,
      });
    },
  });

  const summary = publishSummary(workflow, view);
  const blocked = (summary.blockers?.length ?? 0) > 0;

  return (
    <PublishDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          publish.reset();
          form.reset();
        }

        onOpenChange(next);
      }}
      title={workflow.activeVersionId === null ? "Publish workflow" : "Publish changes"}
      description="The new version runs from now on. Earlier versions stay in Versions."
      summary={summary}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();

          // ⌘Enter submits through `requestSubmit`, which a disabled Publish does not stop.
          if (blocked) return;

          void form.handleSubmit().catch(() => undefined);
        }}
      >
        <form.Field
          name="note"
          validators={{ onDynamic: ({ value }) => whatChangedProblem(value) ?? undefined }}
        >
          {(field) => {
            const error = shownError(field.state.meta, field.form.state.submissionAttempts > 0);

            return (
              <Field data-invalid={error ? true : undefined}>
                <FieldLabel htmlFor="publish-note">What changed</FieldLabel>
                <Textarea
                  id="publish-note"
                  name={field.name}
                  rows={3}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  onBlur={field.handleBlur}
                  aria-invalid={error ? true : undefined}
                  placeholder="Optional"
                />
                {error ? (
                  <FieldError>{String(error)}</FieldError>
                ) : (
                  <FieldDescription>
                    Shows in Versions. Up to {WHAT_CHANGED_MAX} characters.
                  </FieldDescription>
                )}
              </Field>
            );
          }}
        </form.Field>
        {publish.isError && (
          <p className="text-sm text-pretty text-foreground" role="alert">
            {publish.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={blocked} loading={publish.isPending || publish.isSuccess}>
            Publish
          </Button>
        </div>
      </form>
    </PublishDialog>
  );
}
