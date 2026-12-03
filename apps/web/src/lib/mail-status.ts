import { DRAFT_STATUS_SYNC_PATH, MAILBOX_STATUS_SYNC_PATH } from "@comp/core/api";
import { googleConnectionState, type MailboxStatus } from "@comp/core/email";
import { useLiveQuery } from "@tanstack/react-db";
import { readOnly } from "./read-only-collection.ts";

type Grant = {
  id: string;
  status: MailboxStatus;
  granted_scopes: readonly string[];
  updated_at: string;
};

export const mailboxCollection = readOnly<Grant>("mailbox-status", MAILBOX_STATUS_SYNC_PATH);

export const draftStatusCollection = readOnly<{ id: string; status: string; updated_at: string }>(
  "draft-status",
  DRAFT_STATUS_SYNC_PATH,
);

export function useMailState(workspaceId: string) {
  const result = useLiveQuery({
    query: (q) =>
      q
        .from({ mailbox: mailboxCollection(workspaceId) })
        .orderBy(({ mailbox }) => mailbox.updated_at, "desc")
        .orderBy(({ mailbox }) => mailbox.id, "asc"),
  });

  if (!result.isReady) return undefined;

  return googleConnectionState(
    (result.data ?? []).map((row) => ({ status: row.status, grantedScopes: row.granted_scopes })),
  );
}
