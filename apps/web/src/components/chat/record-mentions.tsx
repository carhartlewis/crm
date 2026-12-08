import certificate from "@carbon/icons/es/certificate/16.js";
import checkboxChecked from "@carbon/icons/es/checkbox--checked/16.js";
import debug from "@carbon/icons/es/debug/16.js";
import documentIcon from "@carbon/icons/es/document/16.js";
import laptop from "@carbon/icons/es/laptop/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import { RecordChip } from "@comp/ui/patterns/record-list";
import { type ComponentType, createContext, type ReactNode, useContext, useMemo } from "react";
import { type ChatRecord, mentionableRecords, useChatRecords } from "../../lib/chat-records.ts";
import { pageById } from "../../lib/pages.ts";
import { useOpenRecords } from "../../lib/records.ts";
import type { MentionableRecord, RecordMention } from "../../lib/reply-markdown.ts";
import { RecordMarkView } from "../compliance/visuals.tsx";

/**
 * The workspace's records a chat names (`useChatRecords`), shared by every message of one chat so
 * the synced rows are read once: replies and the member's own messages link their names, and each
 * mention's chip finds its record here. Outside a chat there are none, and names stay text.
 */
interface ChatRecords {
  readonly mentionable: readonly MentionableRecord[];
  readonly byId: ReadonlyMap<string, ChatRecord>;
}

const NONE: ChatRecords = { mentionable: [], byId: new Map() };

const ChatRecordsContext = createContext<ChatRecords>(NONE);

export function ChatRecordsProvider({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const records = useChatRecords(workspaceId);

  const value = useMemo(
    () => ({
      mentionable: mentionableRecords(records),
      byId: new Map(records.map((record) => [record.id, record])),
    }),
    [records],
  );

  return <ChatRecordsContext.Provider value={value}>{children}</ChatRecordsContext.Provider>;
}

export const useMentionableRecords = () => useContext(ChatRecordsContext).mentionable;

/** Each kind's icon where its record has no avatar or logo: its tab's icon, as in ⌘K. */
const KIND_ICONS = {
  task: pageById("tasks").icon,
  person: pageById("people").icon,
  policy: pageById("policies").icon,
  vendor: pageById("vendors").icon,
  risk: pageById("risks").icon,
  framework: carbonIcon(certificate),
  control: carbonIcon(checkboxChecked),
  evidence: carbonIcon(documentIcon),
  finding: carbonIcon(debug),
  device: carbonIcon(laptop),
} satisfies { readonly [K in RecordMention]: ComponentType };

/**
 * A record a chat names (`:vendor[Slack]{record="ven_…"}`): its chip, with its avatar, logo or
 * kind's icon, opening its sheet over the chat, labelled as the record asks (an evidence item by
 * its name, not its code) or else as the chat wrote it. A record that is gone, or of another kind
 * than the mention says, shows its name as text.
 */
export function RecordMentionChip({
  kind,
  id,
  label,
}: {
  kind: RecordMention;
  id: string;
  label: string;
}) {
  const record = useContext(ChatRecordsContext).byId.get(id);
  const openRecords = useOpenRecords();

  if (record?.kind !== kind) return <>{label}</>;

  const Icon = KIND_ICONS[kind];

  return (
    <RecordChip
      icon={record.mark ? <RecordMarkView mark={record.mark} size="xs" /> : <Icon />}
      label={record.label ?? label}
      onOpen={() => void openRecords(record.sheets)}
    />
  );
}
