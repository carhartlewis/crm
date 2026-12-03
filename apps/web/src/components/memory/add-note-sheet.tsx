import { memoryNoteError } from "@comp/core/memory";
import { Button } from "@comp/ui/components/button";
import { Field, FieldDescription, FieldError } from "@comp/ui/components/field";
import { Textarea } from "@comp/ui/components/textarea";
import {
  AdaptiveSheet,
  AdaptiveSheetContent,
  AdaptiveSheetDescription,
  AdaptiveSheetFooter,
  AdaptiveSheetHeader,
  AdaptiveSheetTitle,
} from "@comp/ui/patterns/adaptive-sheet";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import type { MemoryTarget } from "../../lib/memory.ts";
import { addNote } from "../../lib/memory-sources.ts";
import { sessionQuery } from "../../lib/session.ts";

/**
 * A note in a member's own words. It is optimistic, like a CRM record: the sheet closes at once
 * and the note's source shows in the graph, learning, while Supermemory reads its facts. A
 * refused note leaves the graph and says why.
 */
export function AddNoteSheet({
  workspaceId,
  target,
  subject,
  onClose,
}: {
  workspaceId: string;
  target: MemoryTarget;
  subject: string;
  onClose: () => void;
}) {
  // The API titles the note with the member's name: the optimistic row does the same.
  const { data: author = null } = useQuery({
    ...sessionQuery,
    select: (session) => session?.user.name ?? null,
  });

  const form = useForm({
    defaultValues: { text: "" },
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    onSubmit: ({ value }) => {
      // A rollback without an error rejects with nothing.
      addNote(workspaceId, target, value.text.trim(), author).catch((error?: Error) =>
        toast.error(error?.message ?? "The note couldn't be saved"),
      );
      onClose();
    },
  });

  return (
    <AdaptiveSheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <AdaptiveSheetContent>
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <AdaptiveSheetHeader>
            <AdaptiveSheetTitle>Add note</AdaptiveSheetTitle>
            <AdaptiveSheetDescription>
              {`Something lasting about ${subject}. The assistant recalls it in later chats.`}
            </AdaptiveSheetDescription>
          </AdaptiveSheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            <form.Field
              name="text"
              validators={{ onDynamic: ({ value }) => memoryNoteError(value) }}
            >
              {(field) => {
                const error =
                  form.state.submissionAttempts > 0
                    ? field.state.meta.errors.find(Boolean)
                    : undefined;

                return (
                  <Field data-invalid={error ? true : undefined}>
                    <Textarea
                      name={field.name}
                      aria-label="Note"
                      rows={8}
                      placeholder="We renew every March. Procurement needs a security review first."
                      value={field.state.value}
                      onChange={(event) => field.handleChange(event.target.value)}
                      onBlur={field.handleBlur}
                      aria-invalid={error ? true : undefined}
                    />
                    {error ? (
                      <FieldError>{String(error)}</FieldError>
                    ) : (
                      <FieldDescription>No passwords or private personal details.</FieldDescription>
                    )}
                  </Field>
                );
              }}
            </form.Field>
          </div>
          <AdaptiveSheetFooter>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <form.Subscribe selector={(state) => state.isSubmitting}>
                {(submitting) => (
                  <Button type="submit" loading={submitting}>
                    Add note
                  </Button>
                )}
              </form.Subscribe>
            </div>
          </AdaptiveSheetFooter>
        </form>
      </AdaptiveSheetContent>
    </AdaptiveSheet>
  );
}
