import { mutationOptions, queryOptions } from "@tanstack/react-query";
import type { MailDraftSave } from "@comp/core/api";
import { activitiesCollection } from "./activities.ts";
import { request } from "./api-fetch.ts";

export interface MailDraft {
  revision: string;
  id: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  status: string;
  recordKind: string | null;
  recordId: string | null;
  replyToId: string | null;
}

const draftPath = (id: string) => `/api/mail/drafts/${encodeURIComponent(id)}`;

export const mailDraftQuery = (userId: string, workspaceId: string, id: string) =>
  queryOptions({
    queryKey: ["mail", userId, workspaceId, "draft", id],
    gcTime: 0,
    staleTime: 0,
    queryFn: () => request<MailDraft>(draftPath(id)),
  });

export const deliverMailMutation = mutationOptions({
  mutationFn: async ({
    id,
    input,
    workspaceId,
  }: {
    id: string;
    workspaceId: string;
    input: typeof MailDraftSave.Type;
  }) => {
    const { revision } = await request<{ revision: string }>(draftPath(id), {
      method: "PUT",
      body: JSON.stringify(input),
    });

    const result = await request<{
      id: string;
      gmailMessageId: string;
      logged?: boolean;
      txid?: number;
    }>(`${draftPath(id)}/send?revision=${encodeURIComponent(revision)}`, {
      method: "POST",
    });

    if (result.logged && result.txid)
      await activitiesCollection(workspaceId).utils.awaitTxId(result.txid);

    return result;
  },
});

export const replyDraftMutation = mutationOptions({
  mutationFn: (activityId: string) =>
    request<{ id: string }>(`/api/mail/activities/${encodeURIComponent(activityId)}/reply-draft`, {
      method: "POST",
    }),
});
