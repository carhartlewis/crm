import warning from "@carbon/icons/es/warning/16.js";
import type { ReactNode } from "react";
import { Button } from "../components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/dialog";
import { Icon } from "../components/icon";

// Adapted from comp-neo's confirm-dialog.tsx, on our Dialog (the CRM has no
// AlertDialog). The one question before an action that is hard to undo, such
// as Reset to default or Restore to draft. The title asks it, the description
// says what happens, and the button names the verb and its object, never "OK".
// The app runs the action through `useMutation` and passes `pending`; while
// pending, the button shows its spinner. When the action fails, the dialog
// stays open and `error` says why inside it, with an icon and no red.

export type DialogState = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  keepLabel = "Cancel",
  pending = false,
  error,
  confirmDisabled = false,
  form = false,
  onConfirm,
  children,
}: DialogState & {
  title: string;
  description: ReactNode;
  /** The verb and its object, as the title asks it: "Reset to default", never "OK". */
  confirmLabel: string;
  /** The button that leaves things as they are. */
  keepLabel?: string;
  /** Shows the confirm button's spinner and keeps its width. */
  pending?: boolean;
  /** Why the action failed. Hidden while `pending`. */
  error?: string;
  confirmDisabled?: boolean;
  /**
   * The children are form fields: the dialog is a form that submits through `onConfirm`, so
   * Enter in a field and ⌘Enter confirm it.
   */
  form?: boolean;
  onConfirm: () => void;
  /** More about what happens, under the description. */
  children?: ReactNode;
}) {
  const body = (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {children}
      {error && !pending ? (
        <p className="flex items-start gap-2 text-sm text-pretty text-foreground" role="alert">
          <Icon icon={warning} className="mt-0.5" />
          <span className="min-w-0 select-text">{error}</span>
        </p>
      ) : null}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>{keepLabel}</DialogClose>
        <Button
          disabled={confirmDisabled}
          loading={pending}
          onClick={form ? undefined : onConfirm}
          type={form ? "submit" : "button"}
        >
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent data-slot="confirm-dialog" showCloseButton={false}>
        {form ? (
          // `contents` keeps the dialog's own layout: the form adds no box.
          <form
            className="contents"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {body}
          </form>
        ) : (
          body
        )}
      </DialogContent>
    </Dialog>
  );
}
