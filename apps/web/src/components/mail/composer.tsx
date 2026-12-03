import { draftStatusCollection } from "../../lib/mail-status.ts";
import { eq, useLiveQuery } from "@tanstack/react-db";
import { isoTimestamp } from "../../lib/sync-collections.ts";
import { useHotkeys } from "react-hotkeys-hook";
import { SearchDetail } from "../records/detail-fields.tsx";
import { useState } from "react";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { normaliseAddress } from "@comp/core/email";
import { Button } from "@comp/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@comp/ui/components/field";
import { Textarea } from "@comp/ui/components/textarea";
import {
  AdaptiveSheet,
  AdaptiveSheetContent,
  AdaptiveSheetDescription,
  AdaptiveSheetHeader,
  AdaptiveSheetTitle,
  AdaptiveSheetFooter,
} from "@comp/ui/patterns/adaptive-sheet";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { deliverMailMutation, mailDraftQuery, type MailDraft } from "../../lib/mail.ts";
import { useContacts, useCompanies, useDeals } from "../records/use-comp.ts";
import { TextField } from "../text-field.tsx";

const addresses = (value: string) =>
  value
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter(Boolean);

export default function MailComposer({
  workspaceId,
  userId,
  draftId,
  createFor,
  onClose,
}: {
  workspaceId: string;
  userId: string;
  draftId: string | null;
  createFor: string | null;
  onClose: () => void;
}) {
  const { contacts } = useContacts(workspaceId);

  const { data, error } = useQuery({
    ...mailDraftQuery(userId, workspaceId, draftId ?? ""),
    enabled: !!draftId,
  });

  const { companies } = useCompanies(workspaceId);
  const { deals } = useDeals(workspaceId);

  const options = [
    ...contacts.map((c) => ({
      value: `contact:${c.id}`,
      label: [c.first_name, c.last_name].filter(Boolean).join(" "),
    })),
    ...companies.map((c) => ({ value: `company:${c.id}`, label: c.name })),
    ...deals.map((d) => ({ value: `deal:${d.id}`, label: d.name })),
  ];

  const contact = contacts.find((item) => createFor === `contact:${item.id}`);

  return (
    <AdaptiveSheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AdaptiveSheetContent>
        <AdaptiveSheetHeader>
          <AdaptiveSheetTitle>Compose email</AdaptiveSheetTitle>
          <AdaptiveSheetDescription>Send from your Google Mail account.</AdaptiveSheetDescription>
        </AdaptiveSheetHeader>
        {error ? (
          <p role="alert">{error.message}</p>
        ) : draftId && !data ? (
          <output>Opening draft…</output>
        ) : (
          <MailForm
            key={draftId ?? "new"}
            draft={data}
            initialRecord={data?.recordId ? `${data.recordKind}:${data.recordId}` : createFor}
            options={options}
            workspaceId={workspaceId}
            initialTo={contact?.email ?? ""}
            onClose={onClose}
          />
        )}
      </AdaptiveSheetContent>
    </AdaptiveSheet>
  );
}

function MailForm({
  draft,
  initialTo,
  initialRecord,
  options,
  workspaceId,
  onClose,
}: {
  draft: MailDraft | undefined;
  initialTo: string;
  initialRecord: string | null;
  options: { value: string; label: string }[];
  workspaceId: string;
  onClose: () => void;
}) {
  const [id] = useState(() => draft?.id ?? createId(ID_PREFIXES.outbound_email));

  const [openedDraft] = useState(draft);

  const live = useLiveQuery({
    query: (q) =>
      openedDraft
        ? q.from({ row: draftStatusCollection(workspaceId) }).where(({ row }) => eq(row.id, id))
        : undefined,
  });

  const row = live.data?.[0];

  const changed =
    openedDraft && live.isReady && row?.updated_at !== isoTimestamp(openedDraft.revision);

  const status = row?.status ?? openedDraft?.status;

  const send = useMutation({
    ...deliverMailMutation,
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      toast.success("Email sent");
      onClose();
    },
  });

  const form = useForm({
    defaultValues: {
      record: initialRecord,
      to: openedDraft?.to.join(", ") ?? initialTo,
      cc: openedDraft?.cc.join(", ") ?? "",
      subject: openedDraft?.subject ?? "",
      text: openedDraft?.text ?? "",
    },
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      if (changed || (status && status !== "draft")) return;
      const [kind, recordId] = value.record?.split(":") ?? [];

      const record =
        recordId && (kind === "company" || kind === "contact" || kind === "deal")
          ? ({ kind, id: recordId } as const)
          : undefined;

      await send
        .mutateAsync({
          id,
          workspaceId,
          input: {
            expectedRevision: openedDraft?.revision,
            subject: value.subject,
            text: value.text,
            record,
            to: addresses(value.to),
            cc: addresses(value.cc),
            replyToId: draft?.replyToId ?? undefined,
          },
        })
        .catch(() => undefined);
    },
  });

  const formRef = useHotkeys<HTMLFormElement>(
    "meta+enter,ctrl+enter",
    () => void form.handleSubmit(),
    { enableOnFormTags: true, preventDefault: true },
    [form],
  );

  if (status && status !== "draft") return <output>Delivery status: {status}</output>;

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        {changed && (
          <output>
            This draft changed elsewhere. Reopen it to review the latest version before sending.
          </output>
        )}
        <FieldGroup>
          {(["to", "cc"] as const).map((name) => (
            <form.Field
              key={name}
              name={name}
              validators={{
                onDynamic: ({ value }) => {
                  const list = addresses(value);

                  if (name === "to" && !list.length) return "Add a recipient.";

                  return list.some((address) => !normaliseAddress(address))
                    ? "Enter a valid email address."
                    : undefined;
                },
              }}
            >
              {(field) => (
                <TextField field={field} label={name === "to" ? "To" : "Cc"} autoComplete="off" />
              )}
            </form.Field>
          ))}
          <form.Field name="record">
            {(field) => (
              <Field>
                <FieldLabel>Log on record</FieldLabel>
                <SearchDetail
                  field
                  label="Log on record"
                  value={field.state.value}
                  options={options}
                  none="Do not log"
                  placeholder="Search records…"
                  onSave={(value) => field.handleChange(value)}
                />
              </Field>
            )}
          </form.Field>
          <form.Field name="subject">
            {(field) => <TextField field={field} label="Subject" maxLength={998} />}
          </form.Field>
          <form.Field name="text">
            {(field) => (
              <Field>
                <FieldLabel htmlFor="mail-body">Message</FieldLabel>
                <Textarea
                  id="mail-body"
                  rows={10}
                  maxLength={200000}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                />
              </Field>
            )}
          </form.Field>
        </FieldGroup>
      </div>
      <AdaptiveSheetFooter>
        <Button variant="outline" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!!changed} loading={send.isPending}>
          Send email
        </Button>
      </AdaptiveSheetFooter>
    </form>
  );
}
