import copy16 from "@carbon/icons/es/copy/16.js";
import launch16 from "@carbon/icons/es/launch/16.js";
import type { ConnectionStart } from "@comp/core/api";
import { Button } from "@comp/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@comp/ui/components/field";
import { carbonIcon } from "@comp/ui/components/icon";
import { Input } from "@comp/ui/components/input";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { copyText } from "../../lib/clipboard.ts";
import { roleArnError } from "../../lib/compliance/connection-rules.ts";
import { completeConnectMutation } from "../../lib/compliance/vendor-connections.ts";

const CopyIcon = carbonIcon(copy16);
const LaunchIcon = carbonIcon(launch16);

/** What a connect started that needs the member: a role to create, or keys to paste. */
export type PendingConnect = Exclude<ConnectionStart, { readonly kind: "redirect" }>;

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/**
 * Finishes a connect that the browser can't do alone (spec 9.1.3): `aws-role` creates a read-only
 * role with the CloudFormation link or the CloudShell script, then takes its ARN; `api-key` takes
 * the entry's fields. The API checks either with one read call before it saves. Loaded on demand.
 */
export default function ConnectDialog({
  name,
  pending,
  workspaceId,
  onClose,
}: {
  /** The app, such as "AWS". */
  name: string;
  pending: PendingConnect;
  workspaceId: string;
  onClose: () => void;
}) {
  return pending.kind === "aws-role" ? (
    <AwsRoleDialog name={name} onClose={onClose} start={pending} workspaceId={workspaceId} />
  ) : (
    <ApiKeyDialog name={name} onClose={onClose} start={pending} workspaceId={workspaceId} />
  );
}

function useComplete(name: string, onClose: () => void) {
  return useMutation({
    ...completeConnectMutation,
    onSuccess: () => {
      onClose();
      toast.success(`${name} is connected`);
    },
  });
}

function AwsRoleDialog({
  name,
  start,
  workspaceId,
  onClose,
}: {
  name: string;
  start: Extract<PendingConnect, { readonly kind: "aws-role" }>;
  workspaceId: string;
  onClose: () => void;
}) {
  const complete = useComplete(name, onClose);

  const form = useForm({
    defaultValues: { roleArn: "" },
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await complete
        .mutateAsync({
          workspaceId,
          connectionId: start.connection_id,
          input: { kind: "aws-role", role_arn: value.roleArn.trim() },
        })
        .catch(() => undefined);
    },
  });

  const copyScript = () =>
    void copyText(start.cloudshell_script, {
      done: "Script copied",
      failed: "The script couldn't be copied",
    });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel={`Connect ${name}`}
          description={`Comp AI scans ${name} through a read-only role that trusts only Comp AI. Create the role in the account, then paste its ARN.`}
          error={complete.error?.message}
          form
          onConfirm={() => void form.handleSubmit()}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          open
          pending={submitting}
          title={`Connect ${name}`}
        >
          <ol className="flex min-w-0 flex-col gap-4">
            <li className="flex min-w-0 flex-col gap-2">
              <p className="font-medium">1. Create the role</p>
              <p className="text-pretty text-muted-foreground">
                Open the CloudFormation stack and create it, or run the script in CloudShell. Either
                makes <span className="font-mono text-xs select-text">{start.role_name}</span>.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  nativeButton={false}
                  render={
                    <a
                      aria-label="Open CloudFormation"
                      href={start.cloudformation_url}
                      rel="noreferrer"
                      target="_blank"
                    />
                  }
                  size="sm"
                  variant="outline"
                >
                  <LaunchIcon />
                  Open CloudFormation
                </Button>
                <Button onClick={copyScript} size="sm" type="button" variant="outline">
                  <CopyIcon />
                  Copy CloudShell script
                </Button>
              </div>
              <pre className="max-h-32 min-w-0 overflow-auto rounded-md bg-muted p-2 font-mono text-xs select-text">
                {start.cloudshell_script}
              </pre>
            </li>
            <li className="flex min-w-0 flex-col gap-2">
              <p className="font-medium">2. Paste the role ARN</p>
              <form.Field
                name="roleArn"
                validators={{ onDynamic: ({ value }) => roleArnError(value) }}
              >
                {(field) => (
                  <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                    <FieldLabel htmlFor="role-arn">Role ARN</FieldLabel>
                    <Input
                      autoComplete="off"
                      id="role-arn"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      placeholder="arn:aws:iam::123456789012:role/…"
                      spellCheck={false}
                      value={field.state.value}
                    />
                    <FieldDescription>
                      This setup works until {clock.format(new Date(start.expires_at))}.
                    </FieldDescription>
                    {field.state.meta.errors.length > 0 ? (
                      <FieldError>{String(field.state.meta.errors[0])}</FieldError>
                    ) : null}
                  </Field>
                )}
              </form.Field>
            </li>
          </ol>
        </ConfirmDialog>
      )}
    </form.Subscribe>
  );
}

/** One empty value per field, by its key. */
function blankValues(fields: readonly { readonly key: string }[]) {
  const values: Record<string, string> = {};

  for (const entry of fields) values[entry.key] = "";

  return values;
}

function ApiKeyDialog({
  name,
  start,
  workspaceId,
  onClose,
}: {
  name: string;
  start: Extract<PendingConnect, { readonly kind: "api-key" }>;
  workspaceId: string;
  onClose: () => void;
}) {
  const complete = useComplete(name, onClose);

  const form = useForm({
    defaultValues: { values: blankValues(start.fields) },
    validationLogic: revalidateLogic({ mode: "submit", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await complete
        .mutateAsync({
          workspaceId,
          connectionId: start.connection_id,
          input: {
            kind: "api-key",
            values: Object.fromEntries(
              Object.entries(value.values).map(([key, text]) => [key, text.trim()]),
            ),
          },
        })
        .catch(() => undefined);
    },
  });

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <ConfirmDialog
          confirmLabel={`Connect ${name}`}
          description={`Comp AI checks the keys with one read call before it saves them. Only the API can read them.`}
          error={complete.error?.message}
          form
          onConfirm={() => void form.handleSubmit()}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          open
          pending={submitting}
          title={`Connect ${name}`}
        >
          <div className="flex flex-col gap-4">
            {start.fields.map((entry) => (
              <form.Field
                key={entry.key}
                name={`values.${entry.key}`}
                validators={{
                  onDynamic: ({ value }) =>
                    value.trim() ? undefined : `Enter the ${entry.label.toLowerCase()}`,
                }}
              >
                {(field) => (
                  <Field data-invalid={field.state.meta.errors.length > 0 || undefined}>
                    <FieldLabel htmlFor={`key-${entry.key}`}>{entry.label}</FieldLabel>
                    <Input
                      autoComplete="off"
                      id={`key-${entry.key}`}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      spellCheck={false}
                      type={entry.secret ? "password" : "text"}
                      value={field.state.value}
                    />
                    {field.state.meta.errors.length > 0 ? (
                      <FieldError>{String(field.state.meta.errors[0])}</FieldError>
                    ) : null}
                  </Field>
                )}
              </form.Field>
            ))}
          </div>
        </ConfirmDialog>
      )}
    </form.Subscribe>
  );
}
