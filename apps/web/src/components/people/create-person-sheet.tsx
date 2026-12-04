import { EMPLOYMENTS } from "@comp/core/compliance";
import { fieldError, normalizeField, PERSON_FIELDS } from "@comp/core/records";
import { Field, FieldLabel } from "@comp/ui/components/field";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { dayToIso } from "../../lib/compliance/fields.ts";
import { labelOf, EMPLOYMENT_LABELS } from "../../lib/compliance/labels.ts";
import {
  createPersonMutation,
  peopleCollection,
  type PersonInput,
} from "../../lib/compliance/people.ts";
import type { Person } from "../../lib/compliance/rows.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { DateField } from "../date-field.tsx";
import {
  type CreateSheetProps,
  CreateForm,
  CreateSheetFrame,
} from "../compliance/create-frame.tsx";
import { type Member, useMembers, usePeople } from "../compliance/use-compliance.ts";
import { PersonMark } from "../compliance/visuals.tsx";
import { ChoiceDetail, SearchDetail } from "../records/detail-fields.tsx";
import { TextField } from "../text-field.tsx";

const text = (spec: (typeof PERSON_FIELDS)[keyof typeof PERSON_FIELDS], raw: string) => {
  const result = normalizeField(spec, raw);

  return result.ok ? result.value : null;
};

/** New person (⌥⇧P), from anywhere. */
export default function CreatePersonSheet({ open, onOpenChange, workspaceId }: CreateSheetProps) {
  const { rows: people } = usePeople(workspaceId);
  const { memberOf } = useMembers(workspaceId);
  const openRecord = useOpenRecord();

  const create = useMutation({
    ...createPersonMutation,
    onSuccess: (id, { input }) => {
      onOpenChange(false);
      toast.success(`${input.name} added`, {
        action: { label: "View", onClick: () => void openRecord("person", id) },
      });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <CreateSheetFrame onOpenChange={onOpenChange} open={open}>
      <PersonForm
        onCancel={() => onOpenChange(false)}
        onSubmit={async (input) => {
          // The API refuses a second person with the same email; checking here offers the first.
          const existing = people.find(
            (person) => person.email === input.email.trim().toLowerCase(),
          );

          if (existing) {
            toast.error(`${existing.name} already has that email`, {
              action: { label: "View", onClick: () => void openRecord("person", existing.id) },
            });

            return;
          }

          await create.mutateAsync({
            collection: peopleCollection(workspaceId),
            workspaceId,
            input,
          });
        }}
        memberOf={memberOf}
        people={people.filter((person) => !person.archived_at && person.status !== "left")}
      />
    </CreateSheetFrame>
  );
}

function PersonForm({
  people,
  memberOf,
  onSubmit,
  onCancel,
}: {
  people: readonly Person[];
  memberOf: (id: string | null) => Member | null;
  onSubmit: (input: PersonInput) => Promise<void>;
  onCancel: () => void;
}) {
  const form = useForm({
    defaultValues: {
      name: "",
      email: "",
      title: "",
      department: "",
      manager_person_id: "",
      employment: "employee",
      started_on: "",
    },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await onSubmit({
        name: value.name.trim(),
        email: value.email.trim(),
        title: text(PERSON_FIELDS.title, value.title),
        department: text(PERSON_FIELDS.department, value.department),
        manager_person_id: value.manager_person_id || null,
        employment: value.employment,
        started_at: dayToIso(value.started_on || null),
      }).catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <CreateForm
          description="Someone who works for you. Comp AI tracks the checks they need."
          onCancel={onCancel}
          onSubmit={() => void form.handleSubmit()}
          submitLabel="Add person"
          submitting={submitting}
          title="New person"
        >
          <form.Field
            name="name"
            validators={{ onDynamic: ({ value }) => fieldError(PERSON_FIELDS.name, value) }}
          >
            {(field) => (
              <TextField autoComplete="off" field={field} label="Name" placeholder="Ada Park" />
            )}
          </form.Field>
          <form.Field
            name="email"
            validators={{
              onDynamic: ({ value }) =>
                value.trim() ? fieldError(PERSON_FIELDS.email, value) : "Enter their work email",
            }}
          >
            {(field) => (
              <TextField
                autoComplete="off"
                field={field}
                label="Email"
                placeholder="ada@example.com"
                type="email"
              />
            )}
          </form.Field>
          <div className="@container/fields">
            <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
              <form.Field
                name="title"
                validators={{ onDynamic: ({ value }) => fieldError(PERSON_FIELDS.title, value) }}
              >
                {(field) => <TextField field={field} label="Title" placeholder="Staff engineer" />}
              </form.Field>
              <form.Field
                name="department"
                validators={{
                  onDynamic: ({ value }) => fieldError(PERSON_FIELDS.department, value),
                }}
              >
                {(field) => (
                  <TextField field={field} label="Department" placeholder="Engineering" />
                )}
              </form.Field>
            </div>
          </div>
          <form.Field name="manager_person_id">
            {(field) => (
              <Field>
                <FieldLabel>Manager</FieldLabel>
                <SearchDetail
                  field
                  label="Manager"
                  none="No manager"
                  onSave={(next) => field.handleChange(next ?? "")}
                  options={people.map((person) => ({
                    value: person.id,
                    label: person.name,
                    mark: <PersonMark memberOf={memberOf} person={person} />,
                  }))}
                  placeholder="Search people…"
                  value={field.state.value || null}
                />
              </Field>
            )}
          </form.Field>
          <div className="@container/fields">
            <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
              <form.Field name="employment">
                {(field) => (
                  <Field>
                    <FieldLabel>Employment</FieldLabel>
                    <ChoiceDetail
                      field
                      label="Employment"
                      onSave={(next) => field.handleChange(next ?? "employee")}
                      options={EMPLOYMENTS.map((value) => ({
                        value,
                        label: labelOf(EMPLOYMENT_LABELS, value),
                      }))}
                      value={field.state.value}
                    />
                  </Field>
                )}
              </form.Field>
              <form.Field name="started_on">
                {(field) => <DateField field={field} label="Start date" placeholder="Not set" />}
              </form.Field>
            </div>
          </div>
        </CreateForm>
      )}
    </form.Subscribe>
  );
}
