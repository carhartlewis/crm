import { preloadable } from "@comp/ui/lib/preloadable";
import { useQueryStates, parseAsString, parseAsStringLiteral } from "nuqs";
import { Suspense } from "react";
import { CREATE_KINDS } from "../../lib/create-sheet.ts";

export const CreateTaskSheet = preloadable(() => import("../tasks/create-task-sheet.tsx"));

export const CreatePersonSheet = preloadable(() => import("../people/create-person-sheet.tsx"));

export const CreatePolicySheet = preloadable(() => import("../policies/create-policy-sheet.tsx"));

export const CreateVendorSheet = preloadable(() => import("../vendors/create-vendor-sheet.tsx"));

export const CreateRiskSheet = preloadable(() => import("../risks/create-risk-sheet.tsx"));

/** Every create sheet, mounted once in the shell so hotkeys open them from any page. */
export function CreateSheets({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const [{ create: kind }, set] = useQueryStates({
    create: parseAsStringLiteral(CREATE_KINDS),
    createFor: parseAsString,
  });

  // Closing clears the record a new task was for, too.
  const sheet = (open: boolean) => ({
    open,
    onOpenChange: (next: boolean) => {
      if (!next) void set({ create: null, createFor: null });
    },
    userId,
    workspaceId,
  });

  // Kept mounted (closed) so a sheet animates out instead of vanishing.
  return (
    <Suspense fallback={null}>
      <CreateTaskSheet {...sheet(kind === "task")} />
      <CreatePersonSheet {...sheet(kind === "person")} />
      <CreatePolicySheet {...sheet(kind === "policy")} />
      <CreateVendorSheet {...sheet(kind === "vendor")} />
      <CreateRiskSheet {...sheet(kind === "risk")} />
    </Suspense>
  );
}
