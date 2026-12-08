import { useLiveQuery } from "@tanstack/react-db";
import { evidenceCollection, evidenceControlsCollection } from "./compliance/evidence.ts";
import type { RecordMark } from "./compliance/marks.ts";
import type { Control, Evidence, EvidenceControl } from "./compliance/rows.ts";
import { type RecordHit, useRecordHits } from "./record-search.ts";
import type { RecordEntry } from "./records.ts";
import type { MentionableRecord, RecordMention } from "./reply-markdown.ts";

/**
 * The workspace's records a chat names as chips: the records ⌘K finds (less pentest runs, whose
 * labels are generic) plus evidence items. Each has the names a chat writes it by (a control's
 * code, an evidence item's code or name), its mark, and the sheets its chip opens. An evidence
 * item's chip shows its name however the chat wrote it: a person doesn't know the codes. Read from
 * synced rows, so naming a record never sends a request. Pure, so tested.
 */
export interface ChatRecord {
  readonly kind: RecordMention;
  readonly id: string;
  readonly names: readonly string[];
  /** What its chip shows in place of the chat's words for it, if anything. */
  readonly label?: string;
  readonly mark: RecordMark | null;
  readonly sheets: readonly RecordEntry[];
}

/** The directive each ⌘K kind's mention uses; pentest runs get no chip. */
const MENTION_OF = {
  task: "task",
  person: "person",
  policy: "policy",
  vendor: "vendor",
  risk: "risk",
  framework: "framework",
  control: "control",
  pentest: null,
  pentest_finding: "finding",
  device: "device",
} as const satisfies { readonly [K in RecordHit["kind"]]: RecordMention | null };

/** How a chat writes a control: its code (an SCF id or a custom code), alone or before its name. */
const controlNames = (control: Pick<Control, "scf_id" | "name">) => [
  `${control.scf_id} (${control.name})`,
  `${control.scf_id} ${control.name}`,
  control.scf_id,
];

/** How a chat writes an evidence item: its code, its name, or both, in either order. */
const evidenceNames = (item: Pick<Evidence, "code" | "name">) => [
  `${item.code} (${item.name})`,
  `${item.name} (${item.code})`,
  `${item.code}: ${item.name}`,
  `${item.code} — ${item.name}`,
  `${item.code} – ${item.name}`,
  `${item.code} - ${item.name}`,
  `${item.code} ${item.name}`,
  item.code,
  item.name,
];

export function chatRecords(rows: {
  readonly hits: readonly RecordHit[];
  readonly controls: readonly Control[];
  readonly evidence: readonly Evidence[];
  readonly evidenceControls: readonly EvidenceControl[];
}): readonly ChatRecord[] {
  const controls = new Map(rows.controls.map((control) => [control.id, control]));

  // An evidence item opens on the Evidence tab of the first in-scope control it proves.
  const controlOf = new Map<string, string>();

  for (const link of rows.evidenceControls) {
    if (!controlOf.has(link.evidence_id) && controls.get(link.control_id)?.in_scope)
      controlOf.set(link.evidence_id, link.control_id);
  }

  const fromHits = rows.hits.flatMap((hit): ChatRecord[] => {
    const kind = MENTION_OF[hit.kind];

    if (!kind) return [];

    const control = hit.kind === "control" ? controls.get(hit.id) : undefined;

    return [
      {
        kind,
        id: hit.id,
        names: control ? controlNames(control) : [hit.label],
        mark: hit.mark,
        sheets: hit.sheets,
      },
    ];
  });

  const fromEvidence = rows.evidence.flatMap((item): ChatRecord[] => {
    const controlId = controlOf.get(item.id);

    return controlId
      ? [
          {
            kind: "evidence",
            id: item.id,
            names: evidenceNames(item),
            label: item.name,
            mark: null,
            sheets: [{ kind: "control", id: controlId, tab: "evidence" }],
          },
        ]
      : [];
  });

  return [...fromHits, ...fromEvidence];
}

/** Each record once per name, as the reply's name matcher takes them. */
export const mentionableRecords = (records: readonly ChatRecord[]): MentionableRecord[] =>
  records.flatMap((record) =>
    record.names.map((name) => ({ kind: record.kind, id: record.id, name, label: record.label })),
  );

/** A live query's rows, empty until the first arrive. */
const live = <T extends object>(rows: T[] | undefined) => rows ?? [];

/** The workspace's records a chat can name, from its synced collections. */
export function useChatRecords(workspaceId: string) {
  const { hits, controls } = useRecordHits(workspaceId);

  const evidence = live(useLiveQuery((q) => q.from({ row: evidenceCollection(workspaceId) })).data);

  const evidenceControls = live(
    useLiveQuery((q) => q.from({ row: evidenceControlsCollection(workspaceId) })).data,
  );

  return chatRecords({ hits, controls, evidence, evidenceControls });
}
