import draggable16 from "@carbon/icons/es/draggable/16.js";
import type { Soc2Profile } from "@comp/compliance/frameworks";
import { SOC2_PROFILES } from "@comp/core/compliance";
import { Button } from "@comp/ui/components/button";
import { Card } from "@comp/ui/components/card";
import { Checkbox } from "@comp/ui/components/checkbox";
import { carbonIcon } from "@comp/ui/components/icon";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import {
  adoptFrameworkMutation,
  archiveFrameworkMutation,
  frameworkOrderMutation,
  frameworkProfilesMutation,
  frameworksCollection,
  supportedFrameworksQuery,
} from "../../lib/compliance/frameworks.ts";
import { frameworkChoices } from "../../lib/compliance/framework-choices.ts";
import { labelOf, SOC2_PROFILE_LABELS } from "../../lib/compliance/labels.ts";
import type { Framework } from "../../lib/compliance/rows.ts";
import { haptic } from "../../lib/haptics.ts";
import { moveItem } from "../../lib/pinned-order.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { isManager, useMembers } from "../compliance/use-compliance.ts";
import { reorderable } from "../shell/reorder.ts";
import { useFrameworkScores } from "./use-scores.ts";

const GripIcon = carbonIcon(draggable16);

const onError = (error: Error) => toast.error(error.message);

type ProfilePicker =
  | { readonly kind: "adopt"; readonly key: string; readonly name: string }
  | { readonly kind: "edit"; readonly framework: Framework };

/**
 * Settings → Frameworks (spec 4.9): the supported frameworks, each with Add; adopted ones, catalog
 * and custom (ADR 0067), with their score, Archive and a grip to reorder (the order Overview
 * shows); archived ones with Restore, which adopts them again by key. Owners and admins change
 * them; members see the list.
 */
export function FrameworksSettings({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const { data: supported } = useSuspenseQuery(supportedFrameworksQuery);
  const { scored, all } = useFrameworkScores(workspaceId);
  const { roleOf } = useMembers(workspaceId);
  const canManage = isManager(roleOf(userId));
  const openRecord = useOpenRecord();
  const collection = frameworksCollection(workspaceId);
  const [picker, setPicker] = useState<ProfilePicker | null>(null);
  const [archiving, setArchiving] = useState<Framework | null>(null);

  const adopt = useMutation({
    ...adoptFrameworkMutation,
    onSuccess: () => setPicker(null),
    onError,
  });

  const archive = useMutation({
    ...archiveFrameworkMutation,
    onSuccess: () => setArchiving(null),
    onError,
  });

  const profiles = useMutation({
    ...frameworkProfilesMutation,
    onSuccess: () => setPicker(null),
    onError,
  });

  const { mutate: saveOrder } = useMutation({ ...frameworkOrderMutation, onError });

  const ids = scored.map(({ framework }) => framework.id);

  // Drag by the grip; the new order saves once, on drop.
  const listRef = useCallback(
    (list: HTMLUListElement | null) =>
      reorderable({
        handle: "[data-grip]",
        onSlotChange: haptic,
        onCommit: (from, to) => {
          const items = list ? [...list.querySelectorAll<HTMLElement>("[data-framework-id]")] : [];
          const current = items.map((item) => item.dataset["frameworkId"] ?? "");

          saveOrder({ collection, ids: moveItem(current, from, to) });
        },
      })(list),
    [collection, saveOrder],
  );

  // A catalog framework is added by its key; an archived one, catalog or custom, is restored by
  // its key too.
  const adoptByKey = (
    args: { readonly key: string; readonly profiles?: readonly Soc2Profile[] },
    done: string,
  ) => adopt.mutate({ collection, ...args }, { onSuccess: () => toast.success(done) });

  const archived = all.filter((framework) => framework.status === "archived");
  const available = frameworkChoices(supported, all);

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="font-medium text-sm">Your frameworks</h2>
        {scored.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No framework yet. Add one below to see its score on Overview.
          </p>
        ) : (
          <ul
            aria-label="Your frameworks"
            className="flex flex-col gap-2"
            ref={canManage ? listRef : undefined}
          >
            {scored.map(({ framework, score }) => (
              <li data-framework-id={framework.id} data-reorder-item key={framework.id}>
                <Card size="sm">
                  <div className="flex min-w-0 items-center gap-3 px-(--card-spacing)">
                    {canManage && ids.length > 1 ? (
                      <span
                        aria-label={`Drag to reorder ${framework.name}`}
                        className="flex shrink-0 cursor-grab text-muted-foreground"
                        data-grip
                      >
                        <GripIcon />
                      </span>
                    ) : null}
                    <button
                      className="flex min-w-0 flex-1 flex-col text-left outline-none focus-visible:underline"
                      onClick={() => void openRecord("framework", framework.id)}
                      type="button"
                    >
                      <span className="truncate font-medium">{framework.name}</span>
                      <span className="truncate text-muted-foreground tabular-nums">
                        {framework.source === "custom" ? "Custom · " : ""}
                        {score.percent === null
                          ? "No applicable requirements"
                          : `${score.percent}% · ${score.met} of ${score.scored} met`}
                        {framework.key === "soc2"
                          ? ` · ${framework.profiles.map((profile) => labelOf(SOC2_PROFILE_LABELS, profile)).join(", ")}`
                          : ""}
                      </span>
                    </button>
                    {canManage ? (
                      <div className="flex shrink-0 items-center gap-1">
                        {framework.key === "soc2" ? (
                          <Button
                            onClick={() => setPicker({ kind: "edit", framework })}
                            size="sm"
                            variant="ghost"
                          >
                            Edit profiles
                          </Button>
                        ) : null}
                        <Button onClick={() => setArchiving(framework)} size="sm" variant="ghost">
                          Archive
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      {available.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-medium text-sm">Add a framework</h2>
          <ul className="flex flex-col gap-2">
            {available.map((entry) => (
              <li key={entry.key}>
                <Card size="sm">
                  <div className="flex min-w-0 items-center gap-3 px-(--card-spacing)">
                    <span className="min-w-0 flex-1 truncate font-medium">{entry.name}</span>
                    {canManage ? (
                      <Button
                        loading={adopt.isPending && adopt.variables?.key === entry.key}
                        onClick={() =>
                          entry.profiles
                            ? setPicker({ kind: "adopt", key: entry.key, name: entry.name })
                            : adoptByKey({ key: entry.key }, `${entry.name} added`)
                        }
                        size="sm"
                        variant="outline"
                      >
                        Add
                      </Button>
                    ) : null}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {archived.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-medium text-sm">Archived</h2>
          <ul className="flex flex-col gap-2">
            {archived.map((framework) => (
              <li key={framework.id}>
                <Card size="sm">
                  <div className="flex min-w-0 items-center gap-3 px-(--card-spacing)">
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {framework.name}
                    </span>
                    {canManage ? (
                      <Button
                        loading={adopt.isPending && adopt.variables?.key === framework.key}
                        onClick={() =>
                          adoptByKey({ key: framework.key }, `${framework.name} restored`)
                        }
                        size="sm"
                        variant="outline"
                      >
                        Restore
                      </Button>
                    ) : null}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {picker ? (
        <ProfilesDialog
          initial={
            picker.kind === "edit"
              ? picker.framework.profiles.filter((profile): profile is Soc2Profile =>
                  SOC2_PROFILES.some((known) => known === profile),
                )
              : ["security"]
          }
          onCancel={() => setPicker(null)}
          onSave={(chosen) =>
            picker.kind === "adopt"
              ? adoptByKey({ key: picker.key, profiles: chosen }, `${picker.name} added`)
              : profiles.mutate({ collection, id: picker.framework.id, profiles: chosen })
          }
          pending={adopt.isPending || profiles.isPending}
          title={picker.kind === "adopt" ? `Add ${picker.name}` : "Edit SOC 2 profiles"}
        />
      ) : null}

      <ConfirmDialog
        confirmLabel="Archive framework"
        description="Its score leaves Overview. Controls and proofs stay, and Restore brings it back as it was."
        onConfirm={() => archiving && archive.mutate({ collection, id: archiving.id })}
        onOpenChange={(open) => {
          if (!open) setArchiving(null);
        }}
        open={archiving !== null}
        pending={archive.isPending}
        title={`Archive ${archiving?.name ?? "framework"}?`}
      />
    </div>
  );
}

/** The SOC 2 trust services criteria in scope. Security is always on. */
function ProfilesDialog({
  title,
  initial,
  pending,
  onSave,
  onCancel,
}: {
  title: string;
  initial: readonly Soc2Profile[];
  pending: boolean;
  onSave: (profiles: readonly Soc2Profile[]) => void;
  onCancel: () => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<Soc2Profile>>(new Set([...initial, "security"]));

  return (
    <ConfirmDialog
      confirmLabel="Save profiles"
      description="Pick the trust services criteria your report covers. Security is always in scope."
      onConfirm={() => onSave(SOC2_PROFILES.filter((profile) => chosen.has(profile)))}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      open
      pending={pending}
      title={title}
    >
      <div className="flex flex-col gap-2">
        {SOC2_PROFILES.map((profile) => (
          <label className="flex items-center gap-2 text-sm select-none" key={profile}>
            <Checkbox
              checked={chosen.has(profile)}
              disabled={profile === "security"}
              onCheckedChange={(checked: boolean) =>
                setChosen((current) => {
                  const next = new Set(current);

                  if (checked) next.add(profile);
                  else next.delete(profile);

                  return next;
                })
              }
            />
            {labelOf(SOC2_PROFILE_LABELS, profile)}
          </label>
        ))}
      </div>
    </ConfirmDialog>
  );
}
