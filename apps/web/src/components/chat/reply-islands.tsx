import { MessageResponse } from "@comp/ui/components/ai-elements/message";
import { EntityLogo } from "@comp/ui/components/entity-logo";
import type { ReactiveIslands } from "@comp/ui/components/markdown";
import { RecordChip } from "@comp/ui/patterns/record-list";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import {
  memberMarkdown,
  type MentionableRecord,
  RECORD_MENTIONS,
  type RecordMention,
  tidyReply,
} from "../../lib/reply-markdown.ts";
import { useWorkspaces } from "../../lib/workspace-directory.ts";
import { RecordMentionChip, useMentionableRecords } from "./record-mentions.tsx";

/** ```` ```island-records ```` : CRM records an older reply listed, by id. */
const RecordsIsland = Schema.Struct({
  kind: Schema.Literals(["company", "contact", "deal"]),
  ids: Schema.Array(Schema.String),
});

/** `:company[Capgo]{record="com_…"}` (or `:contact`, `:deal`): a record named in a sentence. */
const Mention = Schema.Struct({
  label: Schema.String,
  record: Schema.String,
});

const decodeRecords = Schema.decodeUnknownOption(RecordsIsland);
const decodeMention = Schema.decodeUnknownOption(Mention);

function useWorkspaceId() {
  const { session } = useRouteContext({ from: "/_authed/_workspace" });

  return session.session.activeOrganizationId ?? "";
}

function useActiveWorkspace() {
  const id = useWorkspaceId();

  return useWorkspaces(id).find((workspace) => workspace.id === id);
}

function WorkspaceChip({ id, label }: { id: string; label: string }) {
  const workspace = useActiveWorkspace();
  const navigate = useNavigate();

  if (workspace?.id !== id) return <>{label}</>;

  return (
    <RecordChip
      icon={<EntityLogo src={workspace.logo} name={workspace.name} size="xs" />}
      label={label}
      onOpen={() => void navigate({ to: "/settings" })}
    />
  );
}

/**
 * A CRM record named in an older reply (`:company[Capgo]{…}`, `:contact`, `:deal`). CRM records
 * left the app (spec 4.10), so it reads as its name.
 */
function RetiredMention({ label }: { label: string }) {
  return <>{label}</>;
}

const retired: ReactiveIslands[string] = {
  inline: true,
  render: (data) =>
    Option.match(decodeMention(data), {
      onNone: () => null,
      onSome: (found) => <RetiredMention label={found.label} />,
    }),
};

/** A workspace record a message names (`:vendor[Slack]{record="ven_…"}`): its chip. */
const recordMention = (kind: RecordMention): ReactiveIslands[string] => ({
  inline: true,
  render: (data) =>
    Option.match(decodeMention(data), {
      onNone: () => null,
      onSome: (found) => <RecordMentionChip kind={kind} id={found.record} label={found.label} />,
    }),
});

const recordMentions: ReactiveIslands = Object.fromEntries(
  RECORD_MENTIONS.map((kind) => [kind, recordMention(kind)]),
);

/**
 * Components a reply can embed (see the agent's instructions.md). Model output is untrusted: each
 * `render` decodes its data and returns null to show the source instead.
 */
export const replyIslands: ReactiveIslands = {
  // Lists of CRM records from older replies show nothing: the records left the app.
  records: {
    render: (data) =>
      Option.match(decodeRecords(data), {
        onNone: () => null,
        onSome: () => <></>,
      }),
  },
  workspace: {
    inline: true,
    render: (data) =>
      Option.match(decodeMention(data), {
        onNone: () => null,
        onSome: (found) => <WorkspaceChip id={found.record} label={found.label} />,
      }),
  },
  company: retired,
  contact: retired,
  deal: retired,
  ...recordMentions,
};

const NO_RECORDS: readonly MentionableRecord[] = [];

const NO_COMPANIES: readonly { id: string; name: string }[] = [];

/**
 * An agent reply with its components, tidied first (`tidyReply`). `touched` are the records the
 * turn's tool calls touched (`turnRecords`); the reply's names for them open them, as do its and
 * the member's names for the workspace's records (`ChatRecordsProvider`).
 */
export function ReplyResponse({
  text,
  streaming,
  touched = NO_RECORDS,
  role,
}: {
  text: string;
  role: "user" | "assistant";
  streaming: boolean;
  touched?: readonly MentionableRecord[];
}) {
  const workspace = useActiveWorkspace();
  const records = useMentionableRecords();

  return (
    <MessageResponse isAnimating={streaming} islands={replyIslands}>
      {role === "user"
        ? memberMarkdown(text, NO_COMPANIES, workspace, records)
        : tidyReply(text, NO_COMPANIES, touched, workspace, records)}
    </MessageResponse>
  );
}
