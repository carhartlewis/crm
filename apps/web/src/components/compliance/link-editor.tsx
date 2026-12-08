import close16 from "@carbon/icons/es/close/16.js";
import type { LinkSourceKind } from "@comp/core/compliance";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  isLinkTarget,
  type LinkEntry,
  withEvidence,
  withoutLink,
  withPicked,
} from "../../lib/compliance/finding-rules.ts";
import { LINKED_BY_LABELS, labelOf } from "../../lib/compliance/labels.ts";
import type {
  Control,
  Evidence,
  EvidenceControl,
  SourceControlLink,
} from "../../lib/compliance/rows.ts";
import { updateLinksMutation } from "../../lib/compliance/vendor-connections.ts";
import { ChoiceDetail } from "../records/detail-fields.tsx";
import { ControlPicker, pickableControls } from "./control-picker.tsx";
import { ControlLink } from "./visuals.tsx";

const RemoveIcon = carbonIcon(close16);

/** Saves a source's links, shown once they sync back; a refusal says why. */
function useLinkWrite(workspaceId: string, sourceKind: LinkSourceKind, sourceId: string) {
  const update = useMutation({
    ...updateLinksMutation,
    onError: (error) => toast.error(error.message),
  });

  return {
    save: (links: readonly LinkEntry[]) =>
      update.mutate({ workspaceId, sourceKind, sourceId, links }),
    pending: update.isPending,
  };
}

/** Who made a link: "Comp AI 82%", "Rule", "Member". */
const linkedByText = (link: SourceControlLink) =>
  link.linked_by === "jev" && link.confidence !== null
    ? `${labelOf(LINKED_BY_LABELS, link.linked_by)} ${Math.round(link.confidence * 100)}%`
    : labelOf(LINKED_BY_LABELS, link.linked_by);

/**
 * A source's control links (spec 9.1.6), for a finding or a customer requirement: each SCF
 * control with who linked it and the evidence item a fix proves, a remove, and Edit links to add
 * or drop workspace controls. A member's link wins over Comp AI's, and a removed link never
 * comes back on its own. Links target SCF controls and items only, so custom ones (ADR 0067) are
 * not offered.
 */
export function LinkEditor({
  workspaceId,
  sourceKind,
  sourceId,
  links,
  controls,
  evidence,
  evidenceControls,
}: {
  workspaceId: string;
  sourceKind: LinkSourceKind;
  sourceId: string;
  /** The source's active links. */
  links: readonly SourceControlLink[];
  controls: readonly Control[];
  evidence: readonly Evidence[];
  evidenceControls: readonly EvidenceControl[];
}) {
  const write = useLinkWrite(workspaceId, sourceKind, sourceId);
  const byScfId = new Map(controls.map((control) => [control.scf_id, control]));
  const pickable = pickableControls(controls).filter(isLinkTarget);
  const pickableIds = new Set(pickable.map((control) => control.scf_id));

  const evidenceById = new Map(
    evidence.flatMap((item) => (isLinkTarget(item) ? [[item.id, item] as const] : [])),
  );

  const evidenceOptions = (control: Control | undefined) =>
    control
      ? evidenceControls
          .filter((row) => row.control_id === control.id)
          .flatMap((row) => {
            const item = evidenceById.get(row.evidence_id);

            return item ? [{ value: item.code, label: `${item.code} · ${item.name}` }] : [];
          })
          .toSorted((left, right) => left.value.localeCompare(right.value))
      : [];

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {links.length === 0 ? (
        <p className="text-muted-foreground">No control yet. Link one with Edit links.</p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-1">
          {links.map((link) => {
            const control = byScfId.get(link.scf_control_id);
            const options = evidenceOptions(control);

            return (
              <li className="flex min-w-0 items-center gap-3" key={link.scf_control_id}>
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  {control ? (
                    <ControlLink code={control.scf_id} id={control.id} />
                  ) : (
                    <span className="shrink-0 font-mono text-xs tabular-nums select-text">
                      {link.scf_control_id}
                    </span>
                  )}
                  <span className="truncate select-text">
                    {control?.name ?? "Not in this workspace's frameworks"}
                  </span>
                </span>
                <span className="shrink-0 text-muted-foreground">{linkedByText(link)}</span>
                {options.length > 0 ? (
                  <span className="w-40 shrink-0">
                    <ChoiceDetail
                      label="Evidence item"
                      none="No evidence item"
                      onSave={(code) => write.save(withEvidence(links, link.scf_control_id, code))}
                      options={options}
                      value={link.evidence_code}
                    />
                  </span>
                ) : null}
                <Button
                  aria-label={`Remove ${link.scf_control_id}`}
                  disabled={write.pending}
                  onClick={() => write.save(withoutLink(links, link.scf_control_id))}
                  size="icon-xs"
                  variant="ghost"
                >
                  <RemoveIcon />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-muted-foreground">Edit links</span>
        <ControlPicker
          controls={pickable}
          label="Linked controls"
          onChange={(ids) => {
            const picked = pickable.flatMap((control) =>
              ids.includes(control.id) ? [control.scf_id] : [],
            );

            write.save(withPicked(links, pickableIds, picked));
          }}
          value={pickable.flatMap((control) =>
            links.some((link) => link.scf_control_id === control.scf_id) ? [control.id] : [],
          )}
        />
      </div>
    </div>
  );
}

/**
 * A compact link picker for a list row (a customer requirement's control): the linked SCF ids,
 * and the picker to change them. An unlinked requirement asks for one.
 */
export function LinkPicker({
  workspaceId,
  sourceKind,
  sourceId,
  links,
  controls,
}: {
  workspaceId: string;
  sourceKind: LinkSourceKind;
  sourceId: string;
  links: readonly SourceControlLink[];
  controls: readonly Control[];
}) {
  const write = useLinkWrite(workspaceId, sourceKind, sourceId);
  const pickable = pickableControls(controls).filter(isLinkTarget);
  const pickableIds = new Set(pickable.map((control) => control.scf_id));

  return (
    <ControlPicker
      controls={pickable}
      label="Control"
      onChange={(ids) => {
        const picked = pickable.flatMap((control) =>
          ids.includes(control.id) ? [control.scf_id] : [],
        );

        write.save(withPicked(links, pickableIds, picked));
      }}
      value={pickable.flatMap((control) =>
        links.some((link) => link.scf_control_id === control.scf_id) ? [control.id] : [],
      )}
    />
  );
}
