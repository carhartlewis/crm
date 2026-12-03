import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@comp/ui/components/ai-elements/prompt-input";
import { Button } from "@comp/ui/components/button";
import { PageShell } from "@comp/ui/patterns/page-shell";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { createWorkflowMutation, newWorkflowId } from "../../lib/synced-workflows.ts";
import { NEW_WORKFLOW_SUGGESTIONS, workflowHref } from "../../lib/workflow-list.ts";
import { WorkspacePageHeader } from "../shell/page-header.tsx";

/** Puts the caret in the box as it appears, without scrolling; not on touch screens. */
function focusField(field: HTMLTextAreaElement | null) {
  if (field && matchMedia("(pointer: fine)").matches) field.focus({ preventScroll: true });
}

/**
 * New workflow (spec 8.2, as comp-neo): one question and the chat composer at page size, with
 * suggestions. Send creates the draft with the request as its chat's first message, then opens the
 * editor, where the `workflows` agent starts on it. The button keeps its spinner until the editor
 * shows. A refused create puts the request back in the box.
 */
export function NewWorkflowPage({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  const field = useRef<HTMLTextAreaElement | null>(null);
  // One id per visit: a retry after a refused create finishes the same draft.
  const [draftId] = useState(newWorkflowId);

  const create = useMutation({
    ...createWorkflowMutation,
    onSuccess: (id) => void router.navigate({ href: workflowHref(id) }),
    onError: (error, { message }) => {
      if (field.current && field.current.value === "") field.current.value = message;

      toast.error(error.message);
    },
  });

  const busy = create.isPending || create.isSuccess;

  const setField = useCallback((element: HTMLTextAreaElement | null) => {
    field.current = element;
    focusField(element);
  }, []);

  const suggest = (text: string) => {
    const box = field.current;

    if (!box) return;

    box.value = text;
    box.focus();
    box.setSelectionRange(text.length, text.length);
  };

  return (
    <PageShell contained width="full">
      <WorkspacePageHeader>
        <span />
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-8 overflow-y-auto px-4 pb-8">
        <h1 className="animate-enter text-center text-2xl font-medium tracking-tight text-balance select-none">
          What should this workflow do?
        </h1>
        <div className="animate-enter enter-delay-1 flex w-full max-w-3xl flex-col gap-4">
          <PromptInput
            beam
            onSubmit={({ text }) => {
              const message = text.trim();

              if (message && !busy) create.mutate({ workspaceId, id: draftId, message });
            }}
          >
            <PromptInputBody>
              <PromptInputTextarea
                aria-label="What the workflow should do"
                className="min-h-28"
                disabled={busy}
                placeholder="Describe it in your own words"
                ref={setField}
              />
            </PromptInputBody>
            <PromptInputFooter className="justify-end">
              <PromptInputSubmit
                aria-label="Create workflow"
                disabled={busy}
                status={busy ? "submitted" : "ready"}
              />
            </PromptInputFooter>
          </PromptInput>
          <div className="flex flex-col gap-1 select-none">
            <p className="px-2 text-sm text-muted-foreground">Or start from one of these</p>
            {NEW_WORKFLOW_SUGGESTIONS.map((suggestion) => (
              <Button
                className="w-full min-w-0 justify-start"
                disabled={busy}
                key={suggestion}
                onClick={() => suggest(suggestion)}
                variant="ghost"
              >
                <span className="truncate">{suggestion}</span>
              </Button>
            ))}
          </div>
        </div>
      </div>
    </PageShell>
  );
}
