import { POLICY_COMMENTS_SYNC_PATH } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Button } from "@comp/ui/components/button";
import { Textarea } from "@comp/ui/components/textarea";
import { useLiveQuery, eq } from "@tanstack/react-db";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { readOnly } from "../../lib/read-only-collection.ts";
import { writeAndAwait } from "../../lib/compliance/write.ts";

type Comment = {
  id: string;
  policy_id: string;
  parent_id: string | null;
  author_id: string;
  body: string;
  quote: string | null;
  resolved: boolean;
  created_at: string;
};

const comments = readOnly<Comment>("policy-comments", POLICY_COMMENTS_SYNC_PATH);

export function PolicyComments({
  workspaceId,
  policyId,
  nameOf,
  quote,
  clear,
}: {
  workspaceId: string;
  policyId: string;
  nameOf: (id: string) => string | null | undefined;
  quote: string;
  clear: () => void;
}) {
  const collection = comments(workspaceId);

  const query = useLiveQuery({
    query: (q) =>
      q
        .from({ c: collection })
        .where(({ c }) => eq(c.policy_id, policyId))
        .orderBy(({ c }) => c.created_at, "asc"),
  });

  const [body, setBody] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);
  const base = `/api/policies/${policyId}/comments`;

  const send = useMutation({
    mutationFn: () =>
      writeAndAwait(collection, base, "POST", {
        id: createId(ID_PREFIXES.policy_comment),
        body,
        quote: quote || undefined,
        parentId: reply ?? undefined,
      }),
    onSuccess: () => {
      setBody("");
      setReply(null);
      clear();
    },
    onError: (e) => toast.error(e.message),
  });

  const resolve = useMutation({
    mutationFn: (c: Comment) =>
      writeAndAwait(collection, `${base}/${c.id}`, "PATCH", { resolved: !c.resolved }),
    onError: (e) => toast.error(e.message),
  });

  const rows = query.data ?? [];
  const threads = rows.filter((c) => !c.parent_id && c.resolved === resolved);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      <div>
        <Button size="xs" variant="ghost" onClick={() => setResolved(!resolved)}>
          {resolved ? "Show open threads" : "Show resolved threads"}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto">
        {threads.map((c) => (
          <article key={c.id} className="flex flex-col gap-2">
            {c.quote && <blockquote className="text-muted-foreground">{c.quote}</blockquote>}
            {[c, ...rows.filter((r) => r.parent_id === c.id)].map((r) => (
              <div key={r.id}>
                <strong>{nameOf(r.author_id) ?? "Member"}</strong>
                <p className="whitespace-pre-wrap">{r.body}</p>
              </div>
            ))}
            <div>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setReply(c.id);
                  clear();
                }}
              >
                Reply
              </Button>
              <Button size="xs" variant="ghost" onClick={() => resolve.mutate(c)}>
                {c.resolved ? "Reopen" : "Resolve"}
              </Button>
            </div>
          </article>
        ))}
        {query.isReady && !threads.length && (
          <p className="text-muted-foreground">
            {resolved ? "No resolved threads." : "No open comments."}
          </p>
        )}
      </div>
      {quote && <blockquote>{quote}</blockquote>}
      {reply && (
        <Button size="xs" variant="ghost" onClick={() => setReply(null)}>
          Cancel reply
        </Button>
      )}
      <Textarea
        aria-label="Comment"
        placeholder={reply ? "Write a reply…" : "Write a comment…"}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <Button
        size="sm"
        disabled={!body.trim()}
        loading={send.isPending}
        onClick={() => send.mutate()}
      >
        {reply ? "Reply" : "Comment"}
      </Button>
    </div>
  );
}
