import { fieldError, normalizeField, RISK_FIELDS } from "@comp/core/records";
import { Field, FieldLabel } from "@comp/ui/components/field";
import { Textarea } from "@comp/ui/components/textarea";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

import { createRiskMutation, type RiskInput, risksCollection } from "../../lib/compliance/risks.ts";
import type { Control } from "../../lib/compliance/rows.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { ControlPicker, pickableControls } from "../compliance/control-picker.tsx";
import {
  type CreateSheetProps,
  CreateForm,
  CreateSheetFrame,
} from "../compliance/create-frame.tsx";
import { type Member, useControls, useMembers } from "../compliance/use-compliance.ts";
import { MemberAvatar } from "../compliance/visuals.tsx";
import { ChoiceDetail } from "../records/detail-fields.tsx";
import { TextField } from "../text-field.tsx";

/** Likelihood and impact, 1 to 5. */
export const LEVELS = [
  { value: "1", label: "1 · Rare" },
  { value: "2", label: "2 · Unlikely" },
  { value: "3", label: "3 · Possible" },
  { value: "4", label: "4 · Likely" },
  { value: "5", label: "5 · Almost certain" },
];

export const IMPACTS = [
  { value: "1", label: "1 · Negligible" },
  { value: "2", label: "2 · Minor" },
  { value: "3", label: "3 · Moderate" },
  { value: "4", label: "4 · Major" },
  { value: "5", label: "5 · Severe" },
];

const level = (raw: string) => (raw ? Number(raw) : null);

/** New risk (⌥⇧R), from anywhere. */
export default function CreateRiskSheet({
  open,
  onOpenChange,
  userId,
  workspaceId,
}: CreateSheetProps) {
  const { rows: controls } = useControls(workspaceId);
  const { members } = useMembers(workspaceId);
  const openRecord = useOpenRecord();

  const create = useMutation({
    ...createRiskMutation,
    onSuccess: (id, { input }) => {
      onOpenChange(false);
      toast.success(`${input.title} added`, {
        action: { label: "View", onClick: () => void openRecord("risk", id) },
      });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <CreateSheetFrame onOpenChange={onOpenChange} open={open}>
      <RiskForm
        controls={pickableControls(controls)}
        members={members}
        onCancel={() => onOpenChange(false)}
        onSubmit={(input, controlIds) =>
          create.mutateAsync({
            collection: risksCollection(workspaceId),
            workspaceId,
            input,
            controlIds,
          })
        }
        userId={userId}
      />
    </CreateSheetFrame>
  );
}

/** A new record links no control until one is picked. */
const NO_CONTROLS: readonly string[] = [];

function RiskForm({
  controls,
  members,
  userId,
  onSubmit,
  onCancel,
}: {
  controls: readonly Control[];
  members: readonly Member[];
  userId: string;
  onSubmit: (input: RiskInput, controlIds: readonly string[]) => Promise<string>;
  onCancel: () => void;
}) {
  const form = useForm({
    defaultValues: {
      title: "",
      description: "",
      scf_risk_id: "",
      likelihood: "",
      impact: "",
      owner_user_id: userId,
      control_ids: NO_CONTROLS,
    },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      const description = normalizeField(RISK_FIELDS.description, value.description);
      const scfRisk = value.scf_risk_id.trim().toUpperCase();

      await onSubmit(
        {
          title: value.title.trim(),
          description: description.ok ? description.value : null,
          scf_risk_id: scfRisk || null,
          owner_user_id: value.owner_user_id || null,
          inherent_likelihood: level(value.likelihood),
          inherent_impact: level(value.impact),
        },
        value.control_ids,
      ).catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <CreateForm
          description="Score it now or later; accept or treat it from its sheet."
          onCancel={onCancel}
          onSubmit={() => void form.handleSubmit()}
          submitLabel="Create risk"
          submitting={submitting}
          title="New risk"
        >
          <form.Field
            name="title"
            validators={{ onDynamic: ({ value }) => fieldError(RISK_FIELDS.title, value) }}
          >
            {(field) => (
              <TextField
                field={field}
                label="Title"
                placeholder="A laptop with customer data is lost"
              />
            )}
          </form.Field>
          <form.Field
            name="description"
            validators={{ onDynamic: ({ value }) => fieldError(RISK_FIELDS.description, value) }}
          >
            {(field) => (
              <Field>
                <FieldLabel htmlFor="field-description">Description</FieldLabel>
                <Textarea
                  className="min-h-20"
                  id="field-description"
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="What could happen, and what it would cost."
                  value={field.state.value}
                />
              </Field>
            )}
          </form.Field>
          <form.Field
            name="scf_risk_id"
            validators={{
              onDynamic: ({ value }) =>
                value.trim() && !/^R-[A-Z]{2,3}-\d{1,2}$/i.test(value.trim())
                  ? "Use an SCF risk id, such as R-AC-4"
                  : undefined,
            }}
          >
            {(field) => (
              <TextField
                description="Optional."
                field={field}
                label="SCF risk"
                placeholder="R-AC-4"
              />
            )}
          </form.Field>
          <div className="@container/fields">
            <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
              <form.Field name="likelihood">
                {(field) => (
                  <Field>
                    <FieldLabel>Likelihood</FieldLabel>
                    <ChoiceDetail
                      field
                      label="Likelihood"
                      none="Not scored"
                      onSave={(next) => field.handleChange(next ?? "")}
                      options={LEVELS}
                      value={field.state.value || null}
                    />
                  </Field>
                )}
              </form.Field>
              <form.Field name="impact">
                {(field) => (
                  <Field>
                    <FieldLabel>Impact</FieldLabel>
                    <ChoiceDetail
                      field
                      label="Impact"
                      none="Not scored"
                      onSave={(next) => field.handleChange(next ?? "")}
                      options={IMPACTS}
                      value={field.state.value || null}
                    />
                  </Field>
                )}
              </form.Field>
            </div>
          </div>
          <form.Field name="owner_user_id">
            {(field) => (
              <Field>
                <FieldLabel>Owner</FieldLabel>
                <ChoiceDetail
                  field
                  label="Owner"
                  none="No owner"
                  onSave={(next) => field.handleChange(next ?? "")}
                  options={members.map((member) => ({
                    value: member.id,
                    label: member.name,
                    mark: <MemberAvatar member={member} />,
                  }))}
                  value={field.state.value || null}
                />
              </Field>
            )}
          </form.Field>
          <form.Field name="control_ids">
            {(field) => (
              <Field>
                <FieldLabel>Controls</FieldLabel>
                <ControlPicker
                  controls={controls}
                  field
                  label="Controls"
                  onChange={(ids) => field.handleChange(ids)}
                  value={field.state.value}
                />
              </Field>
            )}
          </form.Field>
        </CreateForm>
      )}
    </form.Subscribe>
  );
}
