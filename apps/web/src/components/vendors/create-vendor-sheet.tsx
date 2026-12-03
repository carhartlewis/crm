import { VENDOR_CRITICALITIES } from "@comp/core/compliance";
import { fieldError, normalizeField, VENDOR_FIELDS } from "@comp/core/records";
import { Checkbox } from "@comp/ui/components/checkbox";
import { Field, FieldDescription, FieldLabel } from "@comp/ui/components/field";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

import { labelOf, CRITICALITY_LABELS } from "../../lib/compliance/labels.ts";
import {
  createVendorMutation,
  type VendorInput,
  vendorsCollection,
} from "../../lib/compliance/vendors.ts";
import { useOpenRecord } from "../../lib/records.ts";
import {
  type CreateSheetProps,
  CreateForm,
  CreateSheetFrame,
} from "../compliance/create-frame.tsx";
import { type Member, useMembers, useVendors } from "../compliance/use-compliance.ts";
import { MemberAvatar } from "../compliance/visuals.tsx";
import { ChoiceDetail } from "../records/detail-fields.tsx";
import { TextField } from "../text-field.tsx";

/** The data codes a vendor holds, from a comma-separated list ("customer pii, logs"). */
export const dataCodes = (raw: string) => [
  ...new Set(
    raw
      .split(",")
      .map((code) => code.trim().toLowerCase().replaceAll(/\s+/g, "_"))
      .filter(Boolean),
  ),
];

/** New vendor (⌥⇧V), from anywhere. The API fills its integration from the website. */
export default function CreateVendorSheet({
  open,
  onOpenChange,
  userId,
  workspaceId,
}: CreateSheetProps) {
  const { members } = useMembers(workspaceId);
  const { rows: vendors } = useVendors(workspaceId);
  const openRecord = useOpenRecord();

  const create = useMutation({
    ...createVendorMutation,
    onSuccess: (id, { input }) => {
      onOpenChange(false);
      toast.success(`${input.name} added`, {
        action: { label: "View", onClick: () => void openRecord("vendor", id) },
      });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <CreateSheetFrame onOpenChange={onOpenChange} open={open}>
      <VendorForm
        members={members}
        onCancel={() => onOpenChange(false)}
        onSubmit={async (input) => {
          const existing = input.domain
            ? vendors.find(
                (vendor) => vendor.domain === input.domain && vendor.status !== "archived",
              )
            : undefined;

          if (existing) {
            toast.error(`${existing.name} already uses ${input.domain}`, {
              action: { label: "View", onClick: () => void openRecord("vendor", existing.id) },
            });

            return;
          }

          await create.mutateAsync({
            collection: vendorsCollection(workspaceId),
            workspaceId,
            input,
          });
        }}
        userId={userId}
      />
    </CreateSheetFrame>
  );
}

function VendorForm({
  members,
  userId,
  onSubmit,
  onCancel,
}: {
  members: readonly Member[];
  userId: string;
  onSubmit: (input: VendorInput) => Promise<void>;
  onCancel: () => void;
}) {
  const form = useForm({
    defaultValues: {
      name: "",
      domain: "",
      criticality: "medium",
      owner_user_id: userId,
      data_shared: "",
      is_subprocessor: false,
    },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      const domain = normalizeField(VENDOR_FIELDS.domain, value.domain);

      await onSubmit({
        name: value.name.trim(),
        domain: domain.ok ? domain.value : null,
        criticality: value.criticality,
        owner_user_id: value.owner_user_id || null,
        data_shared: dataCodes(value.data_shared),
        is_subprocessor: value.is_subprocessor,
      }).catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <CreateForm
          description="Every vendor is one record. One with an integration can connect later."
          onCancel={onCancel}
          onSubmit={() => void form.handleSubmit()}
          submitLabel="Add vendor"
          submitting={submitting}
          title="New vendor"
        >
          <form.Field
            name="name"
            validators={{ onDynamic: ({ value }) => fieldError(VENDOR_FIELDS.name, value) }}
          >
            {(field) => <TextField field={field} label="Name" placeholder="Amazon Web Services" />}
          </form.Field>
          <form.Field
            name="domain"
            validators={{ onDynamic: ({ value }) => fieldError(VENDOR_FIELDS.domain, value) }}
          >
            {(field) => <TextField field={field} label="Website" placeholder="aws.amazon.com" />}
          </form.Field>
          <div className="@container/fields">
            <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
              <form.Field name="criticality">
                {(field) => (
                  <Field>
                    <FieldLabel>Criticality</FieldLabel>
                    <ChoiceDetail
                      field
                      label="Criticality"
                      onSave={(next) => field.handleChange(next ?? "medium")}
                      options={VENDOR_CRITICALITIES.map((value) => ({
                        value,
                        label: labelOf(CRITICALITY_LABELS, value),
                      }))}
                      value={field.state.value}
                    />
                  </Field>
                )}
              </form.Field>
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
            </div>
          </div>
          <form.Field name="data_shared">
            {(field) => (
              <TextField
                description="Separate kinds with commas."
                field={field}
                label="Data shared"
                placeholder="Customer data, employee data"
              />
            )}
          </form.Field>
          <form.Field name="is_subprocessor">
            {(field) => (
              <Field orientation="horizontal">
                <Checkbox
                  checked={field.state.value}
                  id="field-subprocessor"
                  onCheckedChange={(checked: boolean) => field.handleChange(checked)}
                />
                <FieldLabel htmlFor="field-subprocessor">Subprocessor</FieldLabel>
                <FieldDescription className="sr-only">
                  It processes your customers' data.
                </FieldDescription>
              </Field>
            )}
          </form.Field>
        </CreateForm>
      )}
    </form.Subscribe>
  );
}
