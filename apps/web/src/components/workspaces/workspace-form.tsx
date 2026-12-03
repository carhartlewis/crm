import { websiteError, workspaceNameError, type WorkspaceInput } from "@comp/core/workspace";
import { Button } from "@comp/ui/components/button";
import { FieldGroup } from "@comp/ui/components/field";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import type { ReactNode } from "react";
import { TextField } from "../text-field.tsx";

export interface WorkspaceFormProps {
  /** Resolves when the workspace exists; a rejection keeps the form and its values. */
  readonly onSubmit: (value: WorkspaceInput) => Promise<void>;
  /** Under the submit button, e.g. a way back. */
  readonly footer?: ReactNode;
}

/** Workspace name and website (shared rules from @comp/core/workspace), for the onboarding shell. */
export function WorkspaceForm({ onSubmit, footer }: WorkspaceFormProps) {
  const form = useForm({
    defaultValues: { name: "", website: "" },
    // Validate when a field is left or on submit; after a submit, re-check live as the user types.
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      await onSubmit(value).catch(() => undefined);
    },
  });

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
      className="flex w-full max-w-md flex-col gap-6 text-left"
    >
      <FieldGroup>
        <form.Field
          name="name"
          validators={{ onDynamic: ({ value }) => workspaceNameError(value) }}
        >
          {(field) => (
            <TextField
              field={field}
              label="Workspace name"
              placeholder="Acme Inc."
              autoComplete="organization"
            />
          )}
        </form.Field>
        <form.Field name="website" validators={{ onDynamic: ({ value }) => websiteError(value) }}>
          {(field) => (
            <TextField
              field={field}
              label="Website"
              placeholder="acme.com"
              inputMode="url"
              autoComplete="url"
              description="Your company's site. We use it to recognise your team's domain."
            />
          )}
        </form.Field>
      </FieldGroup>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <Button size="hero" type="submit" loading={submitting}>
            Create workspace
          </Button>
        )}
      </form.Subscribe>
      {footer}
    </form>
  );
}
