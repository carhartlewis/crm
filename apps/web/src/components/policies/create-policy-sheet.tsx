import { REVIEW_FREQUENCIES } from "@comp/core/compliance";
import { fieldError, POLICY_FIELDS } from "@comp/core/records";
import { Button } from "@comp/ui/components/button";
import { Field, FieldLabel } from "@comp/ui/components/field";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { queueFirstMessage, seedNewChat } from "../../lib/chat-api.ts";
import { chatsCollection, startChatMutation } from "../../lib/chats.ts";

import { labelOf, REVIEW_FREQUENCY_LABELS } from "../../lib/compliance/labels.ts";
import {
  createPolicyMutation,
  policiesCollection,
  type PolicyInput,
} from "../../lib/compliance/policies.ts";
import {
  type PolicyTemplate,
  policyTemplates,
  templateControls,
} from "../../lib/compliance/policy-templates.ts";
import type { Control } from "../../lib/compliance/rows.ts";
import { lastPermissionMode } from "../../lib/permission-mode.ts";
import { draftPolicyPrompt, selectRecordChat } from "../../lib/record-agent.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { ControlPicker, pickableControls } from "../compliance/control-picker.tsx";
import {
  type CreateSheetProps,
  CreateForm,
  CreateSheetFrame,
} from "../compliance/create-frame.tsx";
import {
  type Member,
  useControls,
  useEvidence,
  useEvidenceControls,
  useMembers,
  usePolicies,
  usePolicyControls,
} from "../compliance/use-compliance.ts";
import { MemberAvatar } from "../compliance/visuals.tsx";
import { ChoiceDetail, SearchDetail } from "../records/detail-fields.tsx";
import { TextField } from "../text-field.tsx";

interface Submit {
  readonly input: PolicyInput;
  readonly controlIds: readonly string[];
  /** The template it starts from, if one was picked. */
  readonly template: PolicyTemplate | undefined;
  /** Start a chat that drafts the body with the `draft-policy` skill (spec 4.6). */
  readonly draft: boolean;
}

/**
 * New policy (⌥⇧O), from anywhere. It can start from a template: a policy the workspace's
 * frameworks ask for, which names it and links the controls it proves. The body starts empty,
 * or from the agent.
 */
export default function CreatePolicySheet({
  open,
  onOpenChange,
  userId,
  workspaceId,
}: CreateSheetProps) {
  const { rows: controls } = useControls(workspaceId);
  const { rows: evidence } = useEvidence(workspaceId);
  const { rows: evidenceControls } = useEvidenceControls(workspaceId);
  const { rows: policies } = usePolicies(workspaceId);
  const { rows: policyControls } = usePolicyControls(workspaceId);
  const { members } = useMembers(workspaceId);
  const templates = policyTemplates({ evidence, evidenceControls, policies, policyControls });
  const openRecord = useOpenRecord();
  const queryClient = useQueryClient();

  const draftChat = useMutation({
    ...startChatMutation,
    onSuccess: ({ id, sessionId }, { text, record }) => {
      seedNewChat(queryClient, userId, id, sessionId);
      queueFirstMessage(id, { text, files: [] });

      if (record) selectRecordChat("policy", record.id, id);
    },
    onError: (error) => toast.error(error.message),
  });

  const create = useMutation({
    ...createPolicyMutation,
    onError: (error) => toast.error(error.message),
  });

  const submit = async ({ input, controlIds, template, draft }: Submit) => {
    const id = await create.mutateAsync({
      collection: policiesCollection(workspaceId),
      workspaceId,
      input,
      controls: templateControls(template, controlIds),
    });

    onOpenChange(false);

    if (draft) {
      draftChat.mutate({
        workspaceId,
        userId,
        ...draftPolicyPrompt(input.name, template?.code ?? null),
        permissionMode: lastPermissionMode(userId, chatsCollection(workspaceId).toArray),
        record: { kind: "policy", id },
      });
      void openRecord("policy", id, "agent");

      return;
    }

    toast.success(`${input.name} added`, {
      action: { label: "View", onClick: () => void openRecord("policy", id) },
    });
  };

  return (
    <CreateSheetFrame onOpenChange={onOpenChange} open={open}>
      <PolicyForm
        controls={pickableControls(controls)}
        members={members}
        onCancel={() => onOpenChange(false)}
        onSubmit={submit}
        templates={templates}
        userId={userId}
      />
    </CreateSheetFrame>
  );
}

/** A new record links no control until one is picked. */
const NO_CONTROLS: readonly string[] = [];

function PolicyForm({
  controls,
  members,
  templates,
  userId,
  onSubmit,
  onCancel,
}: {
  controls: readonly Control[];
  members: readonly Member[];
  templates: readonly PolicyTemplate[];
  userId: string;
  onSubmit: (submit: Submit) => Promise<void>;
  onCancel: () => void;
}) {
  const form = useForm({
    defaultValues: {
      template: "",
      name: "",
      owner_user_id: userId,
      approver_user_id: "",
      review_frequency: "yearly",
      control_ids: NO_CONTROLS,
      draft: false,
    },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await onSubmit({
        input: {
          name: value.name.trim(),
          owner_user_id: value.owner_user_id || null,
          approver_user_id: value.approver_user_id || null,
          review_frequency: value.review_frequency,
        },
        controlIds: value.control_ids,
        template: templates.find((template) => template.code === value.template),
        draft: value.draft,
      }).catch(() => undefined);
    },
  });

  const memberOptions = members.map((member) => ({
    value: member.id,
    label: member.name,
    mark: <MemberAvatar member={member} />,
  }));

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <CreateForm
          description="Start from a policy your frameworks ask for, or a blank one. Write its body on the Document tab, or let Comp AI draft it."
          extra={
            <Button
              disabled={submitting}
              onClick={() => {
                form.setFieldValue("draft", true);
                void form.handleSubmit();
              }}
              type="button"
              variant="outline"
            >
              Draft it for me
            </Button>
          }
          onCancel={onCancel}
          onSubmit={() => {
            form.setFieldValue("draft", false);
            void form.handleSubmit();
          }}
          submitLabel="Create policy"
          submitting={submitting}
          title="New policy"
        >
          {templates.length > 0 ? (
            <form.Field name="template">
              {(field) => (
                <Field>
                  <FieldLabel>Template</FieldLabel>
                  <SearchDetail
                    field
                    label="Template"
                    none="Blank policy"
                    onSave={(next) => {
                      const previous = templates.find((entry) => entry.code === field.state.value);
                      const chosen = templates.find((entry) => entry.code === next);
                      const name = form.getFieldValue("name");

                      field.handleChange(chosen?.code ?? "");

                      // A template names the policy unless the member already typed a name.
                      if (!name.trim() || name === previous?.name) {
                        form.setFieldValue("name", chosen?.name ?? "");
                      }

                      form.setFieldValue("control_ids", chosen?.controlIds ?? NO_CONTROLS);
                    }}
                    options={templates.map((template) => ({
                      value: template.code,
                      label: template.name,
                    }))}
                    placeholder="Search templates…"
                    value={field.state.value || null}
                  />
                </Field>
              )}
            </form.Field>
          ) : null}
          <form.Field
            name="name"
            validators={{ onDynamic: ({ value }) => fieldError(POLICY_FIELDS.name, value) }}
          >
            {(field) => (
              <TextField field={field} label="Name" placeholder="Access control policy" />
            )}
          </form.Field>
          <div className="@container/fields">
            <div className="grid grid-cols-1 gap-4 @min-[42rem]/fields:grid-cols-2">
              <form.Field name="owner_user_id">
                {(field) => (
                  <Field>
                    <FieldLabel>Owner</FieldLabel>
                    <ChoiceDetail
                      field
                      label="Owner"
                      none="No owner"
                      onSave={(next) => field.handleChange(next ?? "")}
                      options={memberOptions}
                      value={field.state.value || null}
                    />
                  </Field>
                )}
              </form.Field>
              <form.Field name="approver_user_id">
                {(field) => (
                  <Field>
                    <FieldLabel>Approver</FieldLabel>
                    <ChoiceDetail
                      field
                      label="Approver"
                      none="No approver"
                      onSave={(next) => field.handleChange(next ?? "")}
                      options={memberOptions}
                      value={field.state.value || null}
                    />
                  </Field>
                )}
              </form.Field>
            </div>
          </div>
          <form.Field name="review_frequency">
            {(field) => (
              <Field>
                <FieldLabel>Review</FieldLabel>
                <ChoiceDetail
                  field
                  label="Review"
                  onSave={(next) => field.handleChange(next ?? "yearly")}
                  options={REVIEW_FREQUENCIES.map((value) => ({
                    value,
                    label: labelOf(REVIEW_FREQUENCY_LABELS, value),
                  }))}
                  value={field.state.value}
                />
              </Field>
            )}
          </form.Field>
          <form.Field name="control_ids">
            {(field) => (
              <Field>
                <FieldLabel>Controls it proves</FieldLabel>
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
