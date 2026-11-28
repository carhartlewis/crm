import { useSuspenseQuery } from "@tanstack/react-query";
import { stepCodeQuery } from "../../lib/workflows.ts";

export interface EditorCodeProps {
  readonly userId: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly stepKey: string;
}

/**
 * One step's code from the draft, read only (spec 8.5). It loads in its own chunk on the Code
 * tab's hover or focus, and reads the code through `queryOptions`: code never syncs.
 */
export default function EditorCode({ userId, workspaceId, workflowId, stepKey }: EditorCodeProps) {
  const { data } = useSuspenseQuery(stepCodeQuery(userId, workspaceId, workflowId, stepKey));

  if (!data.code) return <p className="text-sm text-muted-foreground">This step has no code.</p>;

  return (
    <pre
      aria-label="Step code"
      className="overflow-auto rounded-md bg-muted px-3 py-2.5 font-mono text-xs select-text"
    >
      <code>{data.code}</code>
    </pre>
  );
}
