import { PageOptions } from "../shell/page-breadcrumb.tsx";
import { DropdownMenuItem } from "@comp/ui/components/dropdown-menu";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { Button } from "@comp/ui/components/button";
import { useLiveSuspenseQuery } from "@tanstack/react-db";
import { policyWorkingCopies } from "../../lib/compliance/policy-working-copy.ts";
import { PolicyDraft, recoverDraft } from "../../lib/compliance/policy-draft.ts";
import { writeAndAwait } from "../../lib/compliance/write.ts";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { ConfirmDialog } from "@comp/ui/patterns/confirm-dialog";
import { Markdown } from "@comp/ui/components/markdown";
import { preloadable } from "@comp/ui/lib/preloadable";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Suspense, useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import {
  draftVersionMutation,
  decideVersionMutation,
  policyVersionQuery,
} from "../../lib/compliance/policies.ts";
import type { Policy, PolicyVersion } from "../../lib/compliance/rows.ts";
import { editUnseen, markEditSeen } from "./seen-edits.ts";

const Editor = preloadable(() => import("./policy-markdown.tsx"));

type DocumentProps = {
  menuItems: ReactNode;
  menuSlot: HTMLElement | null;
  policy: Policy;
  version: PolicyVersion | undefined;
  initial: string;
  previous: PolicyVersion | undefined;
  starter: { body: string; facts: PolicyVersion["facts"] } | null;
  userId: string;
  historical: boolean;
  onEdit: () => void;
  onClean: () => void;
  newerVersion: boolean;
  canDecide: boolean;
  onSaved: () => void;
  onDraft: () => void;
  onUpload: (file: File) => void;
  onAsk: (text: string) => void;
};

type Copies = ReturnType<typeof policyWorkingCopies>;

export function PolicyDocument(props: DocumentProps) {
  if (props.historical || props.policy.status === "archived") return <DocumentContent {...props} />;

  return <LiveDocument {...props} />;
}

function LiveDocument(props: DocumentProps) {
  const base = props.version?.id ?? "new";
  const copies = policyWorkingCopies(props.policy.workspace_id, `${props.policy.id}/${base}`);
  const { data } = useLiveSuspenseQuery({ query: (q) => q.from({ copy: copies }) });

  return <DocumentContent {...props} copies={copies} firstCopy={data[0]} />;
}

function DocumentContent({
  menuItems,
  menuSlot,
  policy,
  version,
  initial,
  userId,
  starter,
  previous,
  historical,
  onEdit,
  onClean,
  newerVersion,
  canDecide,
  onSaved,
  onDraft,
  onUpload,
  onAsk,
  copies,
  firstCopy,
}: DocumentProps & { copies?: Copies; firstCopy?: { body: string; revision: number } }) {
  const key = `comp:policy-draft:${userId}:${policy.workspace_id}:${policy.id}:${version?.id ?? "new"}`;
  const path = `/api/policies/${policy.id}/working-copy/${version?.id ?? "new"}`;
  const recoveryKey = `${key}:revision`;
  const [, refresh] = useState(0);

  const [draft] = useState(
    () =>
      new PolicyDraft(
        firstCopy ?? { body: starter?.body ?? initial, revision: 0 },
        copies
          ? recoverDraft(
              sessionStorage.getItem(recoveryKey) ?? localStorage.getItem(recoveryKey),
              localStorage.getItem(key),
            )
          : null,
        async (edit) => {
          if (!copies) throw new Error("This version is read-only.");
          await writeAndAwait(copies, path, "PUT", edit);
        },
        (edit) => {
          try {
            if (edit) {
              const encoded = JSON.stringify(edit);
              sessionStorage.setItem(recoveryKey, encoded);
              localStorage.setItem(recoveryKey, encoded);
            } else {
              if (localStorage.getItem(recoveryKey) === sessionStorage.getItem(recoveryKey))
                localStorage.removeItem(recoveryKey);
              sessionStorage.removeItem(recoveryKey);
            }

            localStorage.removeItem(key);
          } catch {
            toast.error("Local draft storage is unavailable.");
          }
        },
        () => refresh((n) => n + 1),
      ),
  );

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = () => {
    if (timer.current) clearTimeout(timer.current);

    return draft.flush();
  };

  const subscribe = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !copies) return;

      const receive = () => {
        const row = copies.get(version?.id ?? "new");

        if (row) draft.observe(row);

        if (draft.local) onEdit();
        else onClean();
      };

      const subscription = copies.subscribeChanges(receive);
      receive();

      return () => subscription.unsubscribe();
    },
    [copies, draft, version?.id, onEdit, onClean],
  );

  useMountEffect(() => () => {
    void flush();
  });

  const text = draft.text;
  const [publishOpen, setPublishOpen] = useState(false);
  const [importCount, setImportCount] = useState(0);
  const [comparing, setComparing] = useState(false);

  const agentVersion = version?.source === "agent" || version?.source === "drift";

  // The agent's edit is marked one time: the first time this person sees the version.
  const [unseen, setUnseen] = useState(
    () => agentVersion && !historical && version !== undefined && editUnseen(userId, version.id),
  );

  const before = useQuery({
    ...policyVersionQuery(policy.id, previous?.id ?? ""),
    enabled: (comparing || unseen) && Boolean(previous),
  });

  const file = useRef<HTMLInputElement>(null);
  const changed = text !== initial;

  const save = useMutation({
    ...draftVersionMutation,
    onSuccess: () => {
      localStorage.removeItem(key);
      onSaved();
      toast.success("Version saved for review");
    },
    onError: (e) => toast.error(e.message),
  });

  const decide = useMutation({
    ...decideVersionMutation,
    onError: (e) => toast.error(e.message),
    onSuccess: () => {
      setPublishOpen(false);
      toast.success("Review decision saved");
    },
  });

  const args = { workspaceId: policy.workspace_id, policyId: policy.id };
  const readOnly = policy.status === "archived" || historical;

  function change(value: string) {
    onEdit();
    draft.edit(value);

    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 1200);
  }

  const saveVersion = async (body: string) => {
    if (!(await flush()) || (!readOnly && body !== draft.text)) return;
    save.mutate({
      ...args,
      body,
      facts: { ...(version?.facts ?? policy.facts), ...starter?.facts },
    });
  };

  return (
    <div ref={subscribe} className="flex flex-col gap-4">
      <input
        type="file"
        accept=".md,.markdown,.txt,.pdf,.docx"
        hidden
        ref={file}
        onChange={async (e) => {
          const picked = e.target.files?.[0];

          if (!picked) return;

          if (/\.(pdf|docx)$/i.test(picked.name)) {
            if (!(await flush())) return;
            onUpload(picked);

            return;
          }

          if (picked.size > 1000000) {
            toast.error("Choose a file under 1 MB.");

            return;
          }

          change(await picked.text());
          setImportCount((count) => count + 1);
        }}
      />
      {menuSlot &&
        createPortal(
          <PageOptions label="Policy options">
            {!readOnly && (
              <>
                <DropdownMenuItem onClick={() => void flush().then((ok) => ok && onDraft())}>
                  Draft with Comp AI
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => file.current?.click()}>
                  Import document
                </DropdownMenuItem>
                {changed && (
                  <DropdownMenuItem
                    disabled={draft.conflict || !text.trim() || save.isPending}
                    onClick={() => void saveVersion(text)}
                  >
                    Save version
                  </DropdownMenuItem>
                )}
                {!draft.conflict &&
                  !changed &&
                  !newerVersion &&
                  canDecide &&
                  version &&
                  (version.status === "draft" || version.status === "approved") && (
                    <>
                      <DropdownMenuItem
                        disabled={decide.isPending}
                        onClick={() => setPublishOpen(true)}
                      >
                        Approve and publish
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={decide.isPending}
                        onClick={() =>
                          decide.mutate({ ...args, versionId: version.id, decision: "decline" })
                        }
                      >
                        Decline
                      </DropdownMenuItem>
                    </>
                  )}
              </>
            )}
            {previous && (
              <DropdownMenuItem onClick={() => setComparing(!comparing)}>
                {comparing ? "Close comparison" : `Compare with v${previous.revision}`}
              </DropdownMenuItem>
            )}
            {historical && policy.status !== "archived" && (
              <DropdownMenuItem disabled={save.isPending} onClick={() => void saveVersion(initial)}>
                Restore as new version
              </DropdownMenuItem>
            )}
            {menuItems}
          </PageOptions>,
          menuSlot,
        )}
      {newerVersion && (
        <output>
          A newer version is available in the version selector. Your working draft is still open.
        </output>
      )}
      {draft.conflict ? (
        <section aria-label="Draft conflict" className="flex flex-col gap-3">
          <h3>A newer draft was saved</h3>
          <details>
            <summary>Compare saved text with your edits</summary>
            <div className="grid gap-4 xl:grid-cols-2">
              <section>
                <h4>Saved draft</h4>
                <Markdown>{draft.remote.body}</Markdown>
              </section>
              <section>
                <h4>Your edits</h4>
                <Markdown>{text}</Markdown>
              </section>
            </div>
          </details>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => {
                draft.resolve(false);
                onClean();
              }}
            >
              Use saved draft
            </Button>
            <Button
              onClick={() => {
                draft.resolve(true);
                void flush();
              }}
            >
              Save my edits
            </Button>
          </div>
        </section>
      ) : (
        draft.error && (
          <div>
            <output>{draft.error}</output>{" "}
            <Button variant="ghost" onClick={() => void flush()}>
              Retry save
            </Button>
          </div>
        )
      )}
      {version && (
        <ConfirmDialog
          open={publishOpen}
          onOpenChange={setPublishOpen}
          title={`Publish version ${version.revision}?`}
          description="This version becomes the published policy for members to acknowledge."
          confirmLabel="Publish policy"
          pending={decide.isPending}
          onConfirm={() => decide.mutate({ ...args, versionId: version.id, decision: "publish" })}
        />
      )}
      {comparing && previous ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <section>
            <h3>Version {previous.revision}</h3>
            {before.data ? (
              <Markdown>{before.data.body}</Markdown>
            ) : (
              <p>{before.isError ? "Could not load version" : "Loading…"}</p>
            )}
          </section>
          <section>
            <h3>{changed ? "Working copy" : `Version ${version?.revision}`}</h3>
            <Markdown>{historical ? initial : text}</Markdown>
          </section>
        </div>
      ) : readOnly ? (
        <Markdown>{initial}</Markdown>
      ) : (
        <Suspense fallback={<Markdown>{text}</Markdown>}>
          <Editor
            key={`${importCount}:${draft.editorKey}`}
            previousText={
              unseen && text === initial ? (previous ? before.data?.body : "") : undefined
            }
            onHighlight={() => {
              if (version) markEditSeen(userId, version.id);
              setUnseen(false);
            }}
            text={text}
            change={change}
            ask={(passage) => void flush().then((ok) => ok && onAsk(passage))}
            disabled={save.isPending}
          />
        </Suspense>
      )}
    </div>
  );
}
