import type { MemoryTarget } from "../../lib/memory.ts";
import { MemoryActions, MemoryView } from "../memory/memory-view.tsx";

/** A record's memory in its sheet: the graph, filling the Knowledge tab, plus notes. */
export function RecordKnowledge({
  userId,
  workspaceId,
  target,
  subject,
  researching = false,
}: {
  userId: string;
  workspaceId: string;
  target: MemoryTarget;
  /** The record's name, in copy and at the graph's core. */
  subject: string;
  researching?: boolean;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-3">
      <div className="flex justify-end">
        <MemoryActions />
      </div>
      <MemoryView
        userId={userId}
        workspaceId={workspaceId}
        target={target}
        subject={subject}
        researching={researching}
        fill
      />
    </div>
  );
}
