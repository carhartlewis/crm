import { preloadable } from "@comp/ui/lib/preloadable";
import { RecordSheetHost } from "@comp/ui/patterns/record-sheet/record-sheet";
import { Suspense, type ComponentType } from "react";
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
  task: preloadable(() => import("../tasks/task-sheet.tsx")),
  person: preloadable(() => import("../people/person-sheet.tsx")),
  policy: preloadable(() => import("../policies/policy-sheet.tsx")),
  vendor: preloadable(() => import("../vendors/vendor-sheet.tsx")),
  risk: preloadable(() => import("../risks/risk-sheet.tsx")),
  framework: preloadable(() => import("../frameworks/framework-sheet.tsx")),
  control: preloadable(() => import("../frameworks/control-sheet.tsx")),
  pentest: preloadable(() => import("../pentests/pentest-sheet.tsx")),
  pentest_finding: preloadable(() => import("../pentests/pentest-finding-sheet.tsx")),
  device: preloadable(() => import("../devices/device-sheet.tsx")),
} satisfies { readonly [K in RecordKind]: ComponentType<SheetProps> };

// Only the record on top renders, so warm every kind's chunk with the shell: a record opened
// from another then swaps in at once instead of leaving the sheet empty while it loads.
for (const sheet of Object.values(sheets)) void sheet.preload();

/**
 * The record sheet, mounted once in the shell so `?sheet=<kind>:<id>` opens it over any page (from
 * a table, ⌘K or a link). One sheet frame holds the record on top of the stack: moving from one
 * record to another swaps its content in place, and the frame slides only when the first record
 * opens or the last one closes. Kept mounted (closed) so it animates out instead of vanishing.
 * No kind has a Knowledge tab in phase 1 (spec 4.10); workspace memory stays in settings.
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
    </RecordSheetHost>
  );
}
