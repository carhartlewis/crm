import { Field, FieldLabel } from "@comp/ui/components/field";
import { Textarea } from "@comp/ui/components/textarea";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { latestAcceptanceDay } from "../../lib/compliance/risks.ts";
import type { VendorFinding } from "../../lib/compliance/rows.ts";
import { setFindingStatusMutation } from "../../lib/compliance/vendor-connections.ts";
import { useMinuteClock } from "../../lib/minute-clock.ts";
import { DateField } from "../date-field.tsx";
import { ChoiceDetail } from "../records/detail-fields.tsx";
import { IMPACTS, LEVELS } from "../risks/create-risk-sheet.tsx";

/**
 * Will not fix on a high or critical finding (owners and admins, spec 9.1.6): a risk acceptance
 * with a note, the residual scores and an expiry at most 365 days away. The finding stops
 * blocking its controls until the acceptance expires; then its fix task opens again. Loaded on
 * demand.
 */
export default function WontFixDialog({
  finding,
  workspaceId,
  onClose,
}: {
  finding: VendorFinding;
  workspaceId: string;
  onClose: () => void;
}) {
  const now = new Date(useMinuteClock());
  const latest = latestAcceptanceDay(now);
  const today = now.toISOString().slice(0, 10);

  const accept = useMutation({
    ...setFindingStatusMutation,
    onSuccess: () => {
      onClose();
      toast.success("Accepted until the expiry");
    },
  });

  const form = useForm({
    defaultValues: { note: "", likelihood: "", impact: "", expires_on: "" },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await accept
        .mutateAsync({
          workspaceId,
          findingId: finding.id,
          status: "wont_fix",
          acceptance: {
            note: value.note.trim() || null,
            residual_likelihood: Number(value.likelihood),
            residual_impact: Number(value.impact),
            expires_on: value.expires_on,
          },
        })
        .catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel="Accept and close"
          description="A high or critical finding needs a risk acceptance. It stops blocking its controls until the acceptance expires."
          error={accept.error?.message}
          form
          onConfirm={() => void form.handleSubmit()}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          open
          pending={submitting}
          title={`Won't fix ${finding.check_id}?`}
        >
          <div className="flex flex-col gap-4">
            <form.Field name="note">
              {(field) => (
                <Field>
                  <FieldLabel htmlFor="wont-fix-note">Note</FieldLabel>
                  <Textarea
                    id="wont-fix-note"
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder="Why the finding is acceptable for now."
                    value={field.state.value}
                  />
                </Field>
              )}
            </form.Field>
            <div className="@container/fields">
              <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
                <form.Field
                  name="likelihood"
                  validators={{
                    onDynamic: ({ value }) => (value ? undefined : "Pick a likelihood"),
                  }}
                >
                  {(field) => (
                    <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                      <FieldLabel>Residual likelihood</FieldLabel>
                      <ChoiceDetail
                        field
                        label="Residual likelihood"
                        onSave={(next) => field.handleChange(next ?? "")}
                        options={LEVELS}
                        value={field.state.value || null}
                      />
                    </Field>
                  )}
                </form.Field>
                <form.Field
                  name="impact"
                  validators={{ onDynamic: ({ value }) => (value ? undefined : "Pick an impact") }}
                >
                  {(field) => (
                    <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                      <FieldLabel>Residual impact</FieldLabel>
                      <ChoiceDetail
                        field
                        label="Residual impact"
                        onSave={(next) => field.handleChange(next ?? "")}
                        options={IMPACTS}
                        value={field.state.value || null}
                      />
                    </Field>
                  )}
                </form.Field>
              </div>
            </div>
            <form.Field
              name="expires_on"
              validators={{
                onDynamic: ({ value }) =>
                  !value
                    ? "Pick when it expires"
                    : value > latest
                      ? "An acceptance lasts at most 365 days"
                      : value <= today
                        ? "Pick a day after today"
                        : undefined,
              }}
            >
              {(field) => (
                <DateField
                  description="At most 365 days from today."
                  field={field}
                  label="Expires"
                  placeholder="Pick a day"
                />
              )}
            </form.Field>
          </div>
        </ConfirmDialog>
      )}
    </form.Subscribe>
  );
}
