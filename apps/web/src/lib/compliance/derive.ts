import type {
  Control,
  Framework,
  Requirement,
  RequirementControl,
  VendorDocument,
} from "./rows.ts";

/**
 * Joins over synced compliance rows, done in render. Pure, so tested.
 */

/** The active frameworks whose requirements map each control, by control id. */
export function frameworksByControl(
  frameworks: readonly Framework[],
  requirements: readonly Requirement[],
  links: readonly RequirementControl[],
) {
  const active = new Map(
    frameworks.flatMap((framework) =>
      framework.status === "active" ? [[framework.id, framework] as const] : [],
    ),
  );

  const frameworkOf = new Map(requirements.map((row) => [row.id, row.framework_id]));
  const byControl = new Map<string, Framework[]>();

  for (const link of links) {
    const framework = active.get(frameworkOf.get(link.requirement_id) ?? "");

    if (!framework) continue;

    const list = byControl.get(link.control_id) ?? [];

    if (!list.includes(framework)) list.push(framework);

    byControl.set(link.control_id, list);
  }

  for (const list of byControl.values()) list.sort((left, right) => left.sort - right.sort);

  return byControl;
}

/** The ids of the controls a framework's requirements map. */
export function controlsOfFramework(
  frameworkId: string,
  requirements: readonly Requirement[],
  links: readonly RequirementControl[],
) {
  const mine = new Set(
    requirements.flatMap((row) => (row.framework_id === frameworkId ? [row.id] : [])),
  );

  return new Set(links.flatMap((link) => (mine.has(link.requirement_id) ? [link.control_id] : [])));
}

/** How many controls are in each state, in the order the framework sheet lists them. */
export function stateCounts(controls: readonly Pick<Control, "state">[]) {
  const counts = new Map<string, number>(
    ["passing", "failing", "incomplete", "accepted", "not_applicable"].map((state) => [state, 0]),
  );

  for (const control of controls) counts.set(control.state, (counts.get(control.state) ?? 0) + 1);

  return counts;
}

/** A report counts as expiring this many days before its `valid_until`. */
export const EXPIRING_DAYS = 60;

export type ReportState = "current" | "expiring" | "expired" | "none";

/** A vendor's newest report: the one valid the longest, else the last uploaded. */
export function newestReport(documents: readonly VendorDocument[], vendorId: string) {
  return documents
    .filter((document) => document.vendor_id === vendorId && document.kind !== "dpa")
    .toSorted(
      (left, right) =>
        (right.valid_until ?? "").localeCompare(left.valid_until ?? "") ||
        right.created_at.localeCompare(left.created_at),
    )[0];
}

/** Whether a vendor's newest report is current, expiring soon, expired or missing. */
export function reportState(report: VendorDocument | undefined, now: Date): ReportState {
  if (!report) return "none";

  if (!report.valid_until) return "current";

  const until = new Date(report.valid_until).getTime();

  if (until <= now.getTime()) return "expired";

  return until - now.getTime() <= EXPIRING_DAYS * 86_400_000 ? "expiring" : "current";
}

/** "Mar 2027": a report's expiry as its table cell reads it. */
export function monthYear(iso: string) {
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" }).format(
    new Date(iso),
  );
}
