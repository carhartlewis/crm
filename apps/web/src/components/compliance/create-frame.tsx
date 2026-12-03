import { Button } from "@comp/ui/components/button";
import { FieldGroup } from "@comp/ui/components/field";
import {
  AdaptiveSheet,
  AdaptiveSheetContent,
  AdaptiveSheetDescription,
  AdaptiveSheetFooter,
  AdaptiveSheetHeader,
  AdaptiveSheetTitle,
} from "@comp/ui/patterns/adaptive-sheet";
import type { ReactNode } from "react";

export interface CreateSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly userId: string;
  readonly workspaceId: string;
}

/** A create sheet's frame. Its form mounts only while open, so each opening starts fresh. */
export function CreateSheetFrame({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <AdaptiveSheet onOpenChange={onOpenChange} open={open}>
      <AdaptiveSheetContent>{open ? children : null}</AdaptiveSheetContent>
    </AdaptiveSheet>
  );
}

/**
 * A create form: title and description, the fields, then Cancel and the submit button with its
 * spinner. ⌘Enter submits it, as every form does.
 */
export function CreateForm({
  title,
  description,
  submitLabel,
  submitting,
  onSubmit,
  onCancel,
  children,
  extra,
}: {
  title: string;
  description: string;
  submitLabel: string;
  submitting: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  children: ReactNode;
  /** A second action beside submit, such as "Draft it for me". */
  extra?: ReactNode;
}) {
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <AdaptiveSheetHeader>
        <AdaptiveSheetTitle>{title}</AdaptiveSheetTitle>
        <AdaptiveSheetDescription>{description}</AdaptiveSheetDescription>
      </AdaptiveSheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <FieldGroup>{children}</FieldGroup>
      </div>
      <AdaptiveSheetFooter>
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel} type="button" variant="ghost">
            Cancel
          </Button>
          {extra}
          <Button loading={submitting} type="submit">
            {submitLabel}
          </Button>
        </div>
      </AdaptiveSheetFooter>
    </form>
  );
}
