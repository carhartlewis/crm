import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { decideVersionMutation, unpublishPolicyMutation } from "../../lib/compliance/policies.ts";
import type { Policy, PolicyVersion } from "../../lib/compliance/rows.ts";
import { shortDate } from "../compliance/sheet-parts.tsx";
import { ChoiceDetail } from "../records/detail-fields.tsx";

/**
 * The policy's Published property as a menu: Published publishes its newest draft, Unpublished
 * takes the published version back. Each asks first. People who cannot decide see the date only.
 */
export function PublishedDetail({
  policy,
  published,
  publishable,
  canDecide,
}: {
  policy: Policy;
  /** The version published now. */
  published: PolicyVersion | undefined;
  /** The version Published publishes: the newest draft or approved version. */
  publishable: PolicyVersion | undefined;
  canDecide: boolean;
}) {
  const [asking, setAsking] = useState<"publish" | "unpublish" | null>(null);
  const args = { workspaceId: policy.workspace_id, policyId: policy.id };
  const date = shortDate(published?.published_at ?? null);

  const done = (message: string) => () => {
    setAsking(null);
    toast.success(message);
  };

  const publish = useMutation({
    ...decideVersionMutation,
    onSuccess: done("Policy published"),
    onError: (error) => toast.error(error.message),
  });

  const unpublish = useMutation({
    ...unpublishPolicyMutation,
    onSuccess: done("Policy unpublished"),
    onError: (error) => toast.error(error.message),
  });

  if (!canDecide || policy.status === "archived") return date ?? "Unpublished";

  return (
    <>
      <ChoiceDetail
        label="Published"
        value={published ? "published" : "unpublished"}
        options={[
          { value: "published", label: date ? `Published · ${date}` : "Published" },
          { value: "unpublished", label: "Unpublished" },
        ]}
        onSave={(value) => {
          if (value === "unpublished") setAsking("unpublish");
          else if (publishable) setAsking("publish");
          else toast.error("Write the policy text first.");
        }}
      />
      {publishable && (
        <ConfirmDialog
          open={asking === "publish"}
          onOpenChange={(open) => setAsking(open ? "publish" : null)}
          title={`Publish version ${publishable.revision}?`}
          description="This version becomes the published policy for members to acknowledge."
          confirmLabel="Publish policy"
          pending={publish.isPending}
          onConfirm={() =>
            publish.mutate({ ...args, versionId: publishable.id, decision: "publish" })
          }
        />
      )}
      <ConfirmDialog
        open={asking === "unpublish"}
        onOpenChange={(open) => setAsking(open ? "unpublish" : null)}
        title="Unpublish this policy?"
        description="Members are no longer asked to sign it, and it no longer proves its controls. Publish this version again to keep its signatures."
        confirmLabel="Unpublish policy"
        pending={unpublish.isPending}
        onConfirm={() => unpublish.mutate(args)}
      />
    </>
  );
}
