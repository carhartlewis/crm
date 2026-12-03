import {
  connectorNameError,
  connectorUrlError,
  type IntegrationAudience,
} from "@comp/integrations";
import { Button } from "@comp/ui/components/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@comp/ui/components/field";
import {
  AdaptiveSheet,
  AdaptiveSheetContent,
  AdaptiveSheetDescription,
  AdaptiveSheetFooter,
  AdaptiveSheetHeader,
  AdaptiveSheetTitle,
} from "@comp/ui/patterns/adaptive-sheet";
import { revalidateLogic, useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { addConnectorMutation, customConnectorsCollection } from "../../lib/connections.ts";
import { ChoiceDetail } from "../records/detail-fields.tsx";
import { TextField } from "../text-field.tsx";

/** What the form holds. */
interface NewConnector {
  name: string;
  url: string;
  audience: IntegrationAudience;
}

const NEW_CONNECTOR: NewConnector = {
  name: "",
  url: "",
  audience: "personal",
};

const AUDIENCES: readonly { value: IntegrationAudience; label: string }[] = [
  { value: "personal", label: "Each member connects their own account" },
  { value: "workspace", label: "One account for the workspace" },
];

/**
 * Add any remote MCP server to the workspace by URL. The API checks that it offers MCP OAuth
 * before saving. Its audience says who connects it (spec 9.1.1): each member from its card, as
 * with the built-in apps, or an owner or admin once for the company on its vendor's sheet.
 */
export function AddConnectorSheet({
  workspaceId,
  onClose,
}: {
  workspaceId: string;
  onClose: () => void;
}) {
  const collection = customConnectorsCollection(workspaceId);

  const add = useMutation({
    ...addConnectorMutation,
    onError: (error) => toast.error(error.message),
  });

  const form = useForm({
    defaultValues: NEW_CONNECTOR,
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      const added = await add
        .mutateAsync({ collection, ...value })
        .then(() => true)
        .catch(() => false);

      if (!added) return;

      toast(
        value.audience === "workspace"
          ? `${value.name.trim()} is added. Connect it on its vendor.`
          : `${value.name.trim()} is added. Connect it from its card.`,
      );
      onClose();
    },
  });

  return (
    <AdaptiveSheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <AdaptiveSheetContent>
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <AdaptiveSheetHeader>
            <AdaptiveSheetTitle>Add a connector</AdaptiveSheetTitle>
            <AdaptiveSheetDescription>
              Any remote MCP server that supports sign-in, for each member or for the whole
              workspace.
            </AdaptiveSheetDescription>
          </AdaptiveSheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            <FieldGroup>
              <form.Field
                name="name"
                validators={{ onDynamic: ({ value }) => connectorNameError(value) }}
              >
                {(field) => (
                  <TextField field={field} label="Name" placeholder="Linear" autoComplete="off" />
                )}
              </form.Field>
              <form.Field
                name="url"
                validators={{ onDynamic: ({ value }) => connectorUrlError(value) }}
              >
                {(field) => (
                  <TextField
                    field={field}
                    label="Server URL"
                    placeholder="https://mcp.linear.app/mcp"
                    inputMode="url"
                    autoComplete="off"
                    description="The MCP endpoint, from the app's docs."
                  />
                )}
              </form.Field>
              <form.Field name="audience">
                {(field) => (
                  <Field>
                    <FieldLabel>Who connects it</FieldLabel>
                    <ChoiceDetail
                      field
                      label="Who connects it"
                      onSave={(next) =>
                        field.handleChange(next === "workspace" ? "workspace" : "personal")
                      }
                      options={AUDIENCES}
                      value={field.state.value}
                    />
                    <FieldDescription>
                      A workspace connector is connected once, by an owner or admin, on its vendor.
                    </FieldDescription>
                  </Field>
                )}
              </form.Field>
            </FieldGroup>
          </div>
          <AdaptiveSheetFooter>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <form.Subscribe selector={(state) => state.isSubmitting}>
                {(submitting) => (
                  <Button type="submit" loading={submitting}>
                    Add connector
                  </Button>
                )}
              </form.Subscribe>
            </div>
          </AdaptiveSheetFooter>
        </form>
      </AdaptiveSheetContent>
    </AdaptiveSheet>
  );
}
