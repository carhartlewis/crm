import type { JsonObject } from "@crm/workflows/json";
import { Button } from "@crm/ui/components/button";
import { Checkbox } from "@crm/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@crm/ui/components/dialog";
import { Field, FieldDescription, FieldLabel } from "@crm/ui/components/field";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useId } from "react";
import { TextField } from "../text-field.tsx";
import { type ManualField, manualDefaults, manualFieldError, manualInput } from "./editor-model.ts";

export interface RunInputDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workflowName: string;
  readonly fields: readonly ManualField[];
  /** Starts the run with the typed input. Rejects to keep the dialog open. */
  readonly onRun: (input: JsonObject) => Promise<void>;
}

/**
 * Run now for a workflow that declares manual input (spec 4.5): asks for each field, then starts
 * the run with it.
 */
export function RunInputDialog({ open, onOpenChange, ...form }: RunInputDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open && <RunInputForm {...form} onCancel={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function RunInputForm({
  workflowName,
  fields,
  onRun,
  onCancel,
}: Omit<RunInputDialogProps, "open" | "onOpenChange"> & { onCancel: () => void }) {
  const formId = useId();

  const form = useForm({
    defaultValues: manualDefaults(fields),
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      // The caller shows the error; the dialog stays open for another try.
      await onRun(manualInput(fields, value)).catch(() => undefined);
    },
  });

  return (
    <form
      className="flex flex-col gap-4"
      id={formId}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{`Run ${workflowName || "Untitled workflow"}`}</DialogTitle>
        <DialogDescription>This workflow needs input to run.</DialogDescription>
      </DialogHeader>
      {fields.map((spec) => (
        <form.Field
          key={spec.name}
          name={spec.name}
          validators={{ onDynamic: ({ value }) => manualFieldError(spec, value) }}
        >
          {(field) =>
            spec.type === "boolean" ? (
              <BooleanField
                label={spec.name}
                description={spec.description}
                checked={field.state.value === "true"}
                onChange={(checked) => field.handleChange(checked ? "true" : "")}
              />
            ) : (
              <TextField
                field={field}
                label={spec.required ? spec.name : `${spec.name} (optional)`}
                description={spec.description || undefined}
                inputMode={spec.type === "number" ? "decimal" : undefined}
              />
            )
          }
        </form.Field>
      ))}
      <DialogFooter>
        <Button onClick={onCancel} type="button" variant="ghost">
          Cancel
        </Button>
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <Button loading={submitting} type="submit">
              Run now
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
}

function BooleanField({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();

  return (
    <Field orientation="horizontal">
      <Checkbox checked={checked} id={id} onCheckedChange={(next) => onChange(next === true)} />
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {description && <FieldDescription>{description}</FieldDescription>}
    </Field>
  );
}
