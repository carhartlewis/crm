import { fieldError, normalizeField, TASK_FIELDS } from "@comp/core/records";
import { Field, FieldLabel } from "@comp/ui/components/field";
import { Textarea } from "@comp/ui/components/textarea";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { dayToIso } from "../../lib/compliance/fields.ts";
import type { Control } from "../../lib/compliance/rows.ts";
import { createTaskMutation, type TaskInput, tasksCollection } from "../../lib/compliance/tasks.ts";
import { parseCreateFor, useCreateFor } from "../../lib/create-sheet.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { DateField } from "../date-field.tsx";
import { pickableControls } from "../compliance/control-picker.tsx";
import {
  type CreateSheetProps,
  CreateForm,
  CreateSheetFrame,
} from "../compliance/create-frame.tsx";
import { type Member, useControls, useMembers } from "../compliance/use-compliance.ts";
import { MemberAvatar } from "../compliance/visuals.tsx";
import { SearchDetail } from "../records/detail-fields.tsx";
import { TextField } from "../text-field.tsx";

/** New task (⌥⇧T), from anywhere; from a control, risk or person it starts linked to them. */
export default function CreateTaskSheet({
  open,
  onOpenChange,
  userId,
  workspaceId,
}: CreateSheetProps) {
  const [createFor] = useCreateFor();
  const { rows: controls } = useControls(workspaceId);
  const { members } = useMembers(workspaceId);
  const openRecord = useOpenRecord();

  const create = useMutation({
    ...createTaskMutation,
    onSuccess: (id, { input }) => {
      onOpenChange(false);
      toast.success(`${input.title} added`, {
        action: { label: "View", onClick: () => void openRecord("task", id) },
      });
    },
    onError: (error) => toast.error(error.message),
  });

  const link = parseCreateFor(createFor);

  return (
    <CreateSheetFrame onOpenChange={onOpenChange} open={open}>
      <TaskForm
        controls={pickableControls(controls)}
        key={createFor ?? "new"}
        linked={link}
        members={members}
        onCancel={() => onOpenChange(false)}
        onSubmit={(input) =>
          create.mutateAsync({
            collection: tasksCollection(workspaceId),
            workspaceId,
            userId,
            input,
          })
        }
        userId={userId}
      />
    </CreateSheetFrame>
  );
}

function TaskForm({
  controls,
  members,
  linked,
  userId,
  onSubmit,
  onCancel,
}: {
  controls: readonly Control[];
  members: readonly Member[];
  linked: ReturnType<typeof parseCreateFor>;
  userId: string;
  onSubmit: (input: TaskInput) => Promise<string>;
  onCancel: () => void;
}) {
  const form = useForm({
    defaultValues: {
      title: "",
      description: "",
      assignee_user_id: userId,
      due_on: "",
      control_id: linked?.kind === "control" ? linked.id : "",
    },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      const description = normalizeField(TASK_FIELDS.description, value.description);

      await onSubmit({
        title: value.title.trim(),
        description: description.ok ? description.value : null,
        assignee_user_id: value.assignee_user_id || null,
        due_at: dayToIso(value.due_on || null),
        control_id: value.control_id || null,
        risk_id: linked?.kind === "risk" ? linked.id : null,
        person_id: linked?.kind === "person" ? linked.id : null,
        vendor_id: linked?.kind === "vendor" ? linked.id : null,
        policy_id: linked?.kind === "policy" ? linked.id : null,
      }).catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <CreateForm
          description="It appears at once and syncs to your workspace."
          onCancel={onCancel}
          onSubmit={() => void form.handleSubmit()}
          submitLabel="Create task"
          submitting={submitting}
          title="New task"
        >
          <form.Field
            name="title"
            validators={{ onDynamic: ({ value }) => fieldError(TASK_FIELDS.title, value) }}
          >
            {(field) => (
              <TextField field={field} label="Title" placeholder="Rotate the AWS root keys" />
            )}
          </form.Field>
          <form.Field
            name="description"
            validators={{ onDynamic: ({ value }) => fieldError(TASK_FIELDS.description, value) }}
          >
            {(field) => (
              <Field>
                <FieldLabel htmlFor="field-description">Description</FieldLabel>
                <Textarea
                  className="min-h-20"
                  id="field-description"
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="What needs doing, and how to tell it's done."
                  value={field.state.value}
                />
              </Field>
            )}
          </form.Field>
          <div className="@container/fields">
            <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
              <form.Field name="assignee_user_id">
                {(field) => (
                  <Field>
                    <FieldLabel>Assignee</FieldLabel>
                    <SearchDetail
                      field
                      label="Assignee"
                      none="Unassigned"
                      onSave={(next) => field.handleChange(next ?? "")}
                      options={members.map((member) => ({
                        value: member.id,
                        label: member.name,
                        mark: <MemberAvatar member={member} />,
                      }))}
                      placeholder="Search members…"
                      value={field.state.value || null}
                    />
                  </Field>
                )}
              </form.Field>
              <form.Field name="due_on">
                {(field) => <DateField field={field} label="Due date" placeholder="No due date" />}
              </form.Field>
            </div>
          </div>
          <form.Field name="control_id">
            {(field) => (
              <Field>
                <FieldLabel>Control</FieldLabel>
                <SearchDetail
                  field
                  label="Control"
                  maxResults={50}
                  none="No control"
                  onSave={(next) => field.handleChange(next ?? "")}
                  options={controls.map((control) => ({
                    value: control.id,
                    label: `${control.scf_id} ${control.name}`,
                  }))}
                  placeholder="Search by SCF id or name…"
                  value={field.state.value || null}
                />
              </Field>
            )}
          </form.Field>
        </CreateForm>
      )}
    </form.Subscribe>
  );
}
