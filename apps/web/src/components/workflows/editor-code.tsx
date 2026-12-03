import { CodeBlock } from "@comp/ui/components/code-block";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useDeferredValue } from "react";
import { stepCodeQuery } from "../../lib/workflows.ts";

export interface EditorCodeProps {
  readonly userId: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly stepKey: string;
  /** The synced draft revision. */
  readonly revision: number;
}

/**
 * One step's code from the draft, read only (spec 8.5). It loads in its own chunk on the Code
 * tab's hover or focus, and reads the code through `queryOptions`: code never syncs. When the
 * synced draft moves to a new revision, it reads the code again; the code shown stays until the
 * new code is in (a deferred revision, so the read suspends in the background).
 */
export default function EditorCode({
  userId,
  workspaceId,
  workflowId,
  stepKey,
  revision,
}: EditorCodeProps) {
  const shownRevision = useDeferredValue(revision);

  const { data } = useSuspenseQuery(
    stepCodeQuery(userId, workspaceId, workflowId, stepKey, shownRevision),
  );

  if (!data.code) return <p className="text-sm text-muted-foreground">This step has no code.</p>;

  return (
    <CodeBlock aria-label="Step code" className="min-h-0" code={data.code} lang="typescript" />
  );
}
