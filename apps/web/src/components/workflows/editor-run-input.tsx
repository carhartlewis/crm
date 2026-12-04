import type { JsonObject } from "@comp/workflows/json";
import { Button } from "@comp/ui/components/button";
import { Checkbox } from "@comp/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@comp/ui/components/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@comp/ui/components/field";
import { contactName } from "@comp/core/records";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useId } from "react";
import { useFieldDefinitions } from "../fields/use-fields.ts";
import { type ChoiceOption, SearchDetail } from "../records/detail-fields.tsx";
import { MARK_SIZE } from "../compliance/visuals.tsx";
import { CompanyLogo, ContactAvatar } from "../records/record-visuals.tsx";
import { useCompanies, useContacts, useDeals } from "../records/use-comp.ts";
import { TextField } from "../text-field.tsx";
import {
  type ManualField,
  manualDefaults,
  manualFieldError,
  manualInput,
  type RecordKind,
} from "./editor-model.ts";

export interface RunInputDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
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
        <RunInputForm {...form} onCancel={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RunInputForm({
  workspaceId,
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
            spec.record ? (
              <RecordField
                workspaceId={workspaceId}
                kind={spec.record}
                label={spec.required ? spec.label : `${spec.label} (optional)`}
                description={spec.description}
                value={field.state.value}
                error={field.state.meta.errors[0]}
                onChange={(next) => field.handleChange(next)}
                onBlur={field.handleBlur}
              />
            ) : spec.type === "boolean" ? (
              <BooleanField
                label={spec.label}
                description={spec.description}
                checked={field.state.value === "true"}
                onChange={(checked) => field.handleChange(checked ? "true" : "")}
              />
            ) : (
              <TextField
                field={field}
                label={spec.required ? spec.label : `${spec.label} (optional)`}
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

const PLACEHOLDERS: Readonly<Record<RecordKind, string>> = {
  company: "Search companies…",
  contact: "Search contacts…",
  deal: "Search deals…",
  field: "Search fields…",
};

interface RecordFieldProps {
  readonly workspaceId: string;
  readonly kind: RecordKind;
  readonly label: string;
  readonly description: string;
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
  readonly onBlur: () => void;
}

/** A field that holds a record's ID: pick the record by name from the synced records. */
function RecordField(props: RecordFieldProps) {
  // One component per kind, so only that kind's collection syncs.
  if (props.kind === "company") return <CompanyField {...props} />;

  if (props.kind === "contact") return <ContactField {...props} />;

  if (props.kind === "deal") return <DealField {...props} />;

  return <CustomFieldField {...props} />;
}

function CompanyField(props: RecordFieldProps) {
  const { companies } = useCompanies(props.workspaceId);

  return (
    <RecordPicker
      {...props}
      options={companies
        .filter((company) => !company.archived_at)
        .map((company) => ({
          value: company.id,
          label: company.name,
          mark: <CompanyLogo company={company} size={MARK_SIZE} />,
        }))}
    />
  );
}

function ContactField(props: RecordFieldProps) {
  const { contacts } = useContacts(props.workspaceId);

  return (
    <RecordPicker
      {...props}
      options={contacts
        .filter((contact) => !contact.archived_at)
        .map((contact) => ({
          value: contact.id,
          label: contactName(contact),
          mark: <ContactAvatar contact={contact} size={MARK_SIZE} />,
        }))}
    />
  );
}

function DealField(props: RecordFieldProps) {
  const { deals } = useDeals(props.workspaceId);

  return (
    <RecordPicker
      {...props}
      options={deals
        .filter((deal) => !deal.archived_at)
        .map((deal) => ({ value: deal.id, label: deal.name }))}
    />
  );
}

function CustomFieldField(props: RecordFieldProps) {
  const { definitions } = useFieldDefinitions(props.workspaceId);

  return (
    <RecordPicker
      {...props}
      options={definitions
        .filter((definition) => !definition.archived_at)
        .map((definition) => ({
          value: definition.id,
          label: `${definition.label} (${definition.entity})`,
        }))}
    />
  );
}

function RecordPicker({
  kind,
  label,
  description,
  value,
  error,
  options,
  onChange,
  onBlur,
}: RecordFieldProps & { readonly options: readonly ChoiceOption[] }) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel>{label}</FieldLabel>
      <SearchDetail
        field
        label={label}
        options={options}
        placeholder={PLACEHOLDERS[kind]}
        value={value || null}
        onSave={(next) => {
          onChange(next ?? "");
          onBlur();
        }}
      />
      {description && <FieldDescription>{description}</FieldDescription>}
      {error ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}
