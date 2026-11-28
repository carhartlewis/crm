import type { ApprovalStatus } from "eve/tools/approval";

/**
 * Runs an approval policy that reads the CRM. When the CRM cannot be reached, or the turn has no
 * workflow, the call is refused with the reason instead of opening a dialog with no summary.
 */
export async function guardedApproval(
  policy: () => Promise<ApprovalStatus>,
): Promise<ApprovalStatus> {
  try {
    return await policy();
  } catch (error) {
    return {
      type: "denied",
      reason: error instanceof Error ? error.message : "The CRM could not be reached.",
    };
  }
}
