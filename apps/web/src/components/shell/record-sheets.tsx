import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { preloadable } from "@comp/ui/lib/preloadable";
import { whenIdle } from "@comp/ui/lib/when-idle";
import { RecordSheetHost } from "@comp/ui/patterns/record-sheet/record-sheet";
import { useQueryClient } from "@tanstack/react-query";
import { Suspense, type ComponentType } from "react";
import type { MemoryTarget } from "../../lib/memory.ts";
import {
  isRecordKind,
  type RecordKind,
  useRecordStack,
  useShownRecord,
} from "../../lib/records.ts";

interface SheetProps {
  readonly userId: string;
  readonly workspaceId: string;
}

/** Each record kind's sheet. A kind without one fails type checking. */
const sheets = {
  company: preloadable(() => import("../companies/company-sheet.tsx")),
  contact: preloadable(() => import("../contacts/contact-sheet.tsx")),
  deal: preloadable(() => import("../deals/deal-sheet.tsx")),
} satisfies { readonly [K in RecordKind]: ComponentType<SheetProps> };

// Only the record on top renders, so warm every kind's chunk with the shell: a record opened
// from another then swaps in at once instead of leaving the sheet empty while it loads.
for (const sheet of Object.values(sheets)) void sheet.preload();

/** Each record kind's memory, for warming its Knowledge tab. */
const memoryTargets = {
  company: (companyId) => ({ companyId }),
  contact: (contactId) => ({ contactId }),
  deal: (dealId) => ({ dealId }),
} satisfies { readonly [K in RecordKind]: (id: string) => MemoryTarget };

/**
 * Warms the shown record's Knowledge tab once the browser is idle, however the sheet opened (⌘K,
 * a chat link, a deep link), so the graph is there when the tab is picked. Keyed by record.
 */
function WarmKnowledge({
  userId,
  workspaceId,
  kind,
  id,
}: SheetProps & { kind: RecordKind; id: string }) {
  const queryClient = useQueryClient();

  useMountEffect(() => {
    // The sheet chunks already hold the memory view, so this import resolves at once.
    const warm = () =>
      void import("../memory/memory-view.tsx").then(({ warmMemory }) =>
        warmMemory(queryClient, userId, workspaceId, memoryTargets[kind](id)),
      );

    return whenIdle(warm);
  });

  return null;
}

/**
 * The record sheet, mounted once in the shell so `?sheet=<kind>:<id>` opens it over any page (from
 * a table, ⌘K or a link). One sheet frame holds the record on top of the stack: moving from one
 * record to another swaps its content in place, and the frame slides only when the first record
 * opens or the last one closes. Kept mounted (closed) so it animates out instead of vanishing.
 */
export function RecordSheets(props: SheetProps) {
  const stack = useRecordStack();
  const shown = useShownRecord(stack);
  const kind = shown && isRecordKind(shown.kind) ? shown.kind : undefined;
  const Sheet = kind ? sheets[kind] : undefined;

  return (
    <RecordSheetHost onClose={stack.pop} open={stack.entries.length > 0}>
      <Suspense fallback={null}>
        {Sheet && shown ? <Sheet key={`${shown.kind}:${shown.id}`} {...props} /> : null}
      </Suspense>
      {kind && shown ? (
        <WarmKnowledge key={`${kind}:${shown.id}`} {...props} kind={kind} id={shown.id} />
      ) : null}
    </RecordSheetHost>
  );
}
