import { isOneOf, SEVERITIES } from "@comp/core/compliance";
import { SLA_DAYS } from "@comp/compliance/tasks";
import type { RiskAcceptance, SourceControlLink, VendorFinding, VendorScan } from "./rows.ts";

/**
 * How a vendor's findings read on its sheet (spec 4.7 and 9.1.6), and the control link edits a
 * member makes on a finding or a customer requirement. Pure, so tested.
 */

const DAY = 86_400_000;

/** Days after an acceptance expires before a won't-fix finding must be fixed (spec 9.1.6). */
export const EXPIRED_ACCEPTANCE_GRACE_DAYS = 7;

/** Severities in the order the findings tab sorts them, worst first. */
export const severityRank = (severity: string) => {
  const index = SEVERITIES.findIndex((value) => value === severity);

  return index === -1 ? SEVERITIES.length : index;
};

/** A finding that still needs work: not suppressed, and open or in progress. */
export const isOpenFinding = (finding: Pick<VendorFinding, "status" | "suppressed">) =>
  !finding.suppressed && (finding.status === "open" || finding.status === "in_progress");

/** The open findings of each vendor, by vendor id. */
export function openFindingCounts(findings: readonly VendorFinding[]) {
  const counts = new Map<string, number>();

  for (const finding of findings) {
    if (isOpenFinding(finding)) {
      counts.set(finding.vendor_id, (counts.get(finding.vendor_id) ?? 0) + 1);
    }
  }

  return counts;
}

/**
 * A finding's fix-by date, as its signal sets it (spec 9.1.6): first found plus the severity's
 * SLA while it fails; for won't fix on high or critical, the acceptance's expiry plus 7 days once
 * it no longer holds. Null when nothing is due.
 */
export function findingFixBy(
  finding: Pick<
    VendorFinding,
    "status" | "severity" | "suppressed" | "verified_absent" | "first_found_at"
  >,
  /** The expiry of the finding's risk acceptance, if it has one; null when revoked. */
  acceptanceExpiresAt: string | null,
  now: Date,
) {
  if (finding.suppressed || finding.status === "false_positive" || finding.verified_absent) {
    return null;
  }

  if (finding.status === "wont_fix") {
    if (!wontFixNeedsAcceptance(finding.severity)) return null;

    if (acceptanceExpiresAt && new Date(acceptanceExpiresAt) > now) return null;

    const from = acceptanceExpiresAt ? new Date(acceptanceExpiresAt) : now;

    return new Date(from.getTime() + EXPIRED_ACCEPTANCE_GRACE_DAYS * DAY).toISOString();
  }

  const days = isOneOf(SEVERITIES, finding.severity) ? SLA_DAYS[finding.severity] : null;

  return days === null
    ? null
    : new Date(new Date(finding.first_found_at).getTime() + days * DAY).toISOString();
}

/**
 * When a finding's acceptance stops holding: its latest acceptance's revoke, else its expiry.
 * Null when the finding has no risk or no acceptance.
 */
export function acceptanceEnd(
  acceptances: readonly Pick<
    RiskAcceptance,
    "risk_id" | "created_at" | "revoked_at" | "expires_at"
  >[],
  riskId: string | null,
) {
  if (!riskId) return null;

  const latest = acceptances
    .filter((acceptance) => acceptance.risk_id === riskId)
    .toSorted((left, right) => right.created_at.localeCompare(left.created_at))[0];

  return latest ? (latest.revoked_at ?? latest.expires_at) : null;
}

/** Won't fix on a high or critical finding needs a risk acceptance with an expiry. */
export const wontFixNeedsAcceptance = (severity: string) =>
  severity === "critical" || severity === "high";

/** The statuses a member sets directly; won't fix goes through its own action. */
export const DIRECT_FINDING_STATUSES = [
  "open",
  "in_progress",
  "resolved",
  "false_positive",
] as const;

/** The findings tab shows when the vendor can scan or already has findings (spec 4.7). */
export const showFindingsTab = (scans: boolean, findingCount: number) => scans || findingCount > 0;

/** The findings tab's facets (spec 4.7). */
export type FindingFacet = "severity" | "status" | "control";

/**
 * A finding's place in the findings tab, sorted ascending: open before closed, then worst
 * first. The table breaks ties newest first.
 */
export const findingRank = (finding: VendorFinding) =>
  `${isOpenFinding(finding) ? 0 : 1}:${severityRank(finding.severity)}`;

/** A finding's values for each facet: its severity, its status and its linked SCF controls. */
export function findingFacets(
  linksOf: (findingId: string) => readonly LinkEntry[],
): Record<FindingFacet, (finding: VendorFinding) => string | string[]> {
  return {
    severity: (finding) => finding.severity,
    status: (finding) => finding.status,
    control: (finding) => linksOf(finding.id).map((link) => link.scf_control_id),
  };
}

/** One moment in a finding's history. */
export interface HistoryEntry {
  readonly at: string;
  readonly text: string;
}

/** What happened to a finding, oldest first, from its own columns and its scans. */
export function findingHistory(
  finding: VendorFinding,
  scans: readonly Pick<VendorScan, "id" | "coverage" | "finished_at">[],
): readonly HistoryEntry[] {
  const entries: HistoryEntry[] = [{ at: finding.first_found_at, text: "Found by a scan" }];

  if (finding.last_seen_at !== finding.first_found_at && !finding.verified_absent) {
    entries.push({ at: finding.last_seen_at, text: "Last seen by a scan" });
  }

  if (finding.fix_applied_at) entries.push({ at: finding.fix_applied_at, text: "Fix applied" });

  if (finding.verified_absent && finding.verified_at) {
    const scan = scans.find((row) => row.id === finding.verified_scan_id);

    entries.push({
      at: finding.verified_at,
      text:
        scan?.coverage === "full" ? "A full scan confirmed the fix" : "A scan confirmed the fix",
    });
  }

  return entries.toSorted((left, right) => left.at.localeCompare(right.at));
}

// ─── Control links ───────────────────────────────────────────────────────────────────────────

/** A link as `PATCH /api/control-links` takes it. */
export interface LinkEntry {
  readonly scf_control_id: string;
  readonly evidence_code: string | null;
}

/**
 * Whether a control or an evidence item can be a link's target: only catalog rows. The API checks
 * every link against the SCF catalog, so a custom control or item (ADR 0067) is never offered.
 */
export const isLinkTarget = (row: { readonly source: string }) => row.source === "catalog";

/** A source's active links (not removed by a member), by SCF id. */
export function activeLinks(
  links: readonly SourceControlLink[],
  sourceKind: string,
  sourceId: string,
) {
  return links
    .filter(
      (link) =>
        link.source_kind === sourceKind && link.source_id === sourceId && link.removed_at === null,
    )
    .toSorted((left, right) => left.scf_control_id.localeCompare(right.scf_control_id));
}

/** The active links of every source of one kind, by source id. */
export function linksBySource(links: readonly SourceControlLink[], sourceKind: string) {
  const bySource = new Map<string, SourceControlLink[]>();

  for (const link of links) {
    if (link.source_kind !== sourceKind || link.removed_at !== null) continue;

    const list = bySource.get(link.source_id) ?? [];

    list.push(link);
    bySource.set(link.source_id, list);
  }

  for (const list of bySource.values()) {
    list.sort((left, right) => left.scf_control_id.localeCompare(right.scf_control_id));
  }

  return bySource;
}

const entryOf = (link: LinkEntry): LinkEntry => ({
  scf_control_id: link.scf_control_id,
  evidence_code: link.evidence_code,
});

/** The links with one SCF control added (no evidence item yet); unchanged when it is there. */
export function withLink(links: readonly LinkEntry[], scfControlId: string): readonly LinkEntry[] {
  return links.some((link) => link.scf_control_id === scfControlId)
    ? links.map(entryOf)
    : [...links.map(entryOf), { scf_control_id: scfControlId, evidence_code: null }];
}

/** The links without one SCF control. */
export function withoutLink(
  links: readonly LinkEntry[],
  scfControlId: string,
): readonly LinkEntry[] {
  return links.flatMap((link) => (link.scf_control_id === scfControlId ? [] : [entryOf(link)]));
}

/** The links with a new evidence item on one control. */
export function withEvidence(
  links: readonly LinkEntry[],
  scfControlId: string,
  evidenceCode: string | null,
): readonly LinkEntry[] {
  return links.map((link) =>
    link.scf_control_id === scfControlId
      ? { scf_control_id: scfControlId, evidence_code: evidenceCode }
      : entryOf(link),
  );
}

/**
 * The links after the picker's choice of workspace controls: picked controls are kept or added,
 * unpicked ones removed. Links to SCF controls outside the workspace stay: the picker can't show
 * them, and each has its own remove.
 */
export function withPicked(
  links: readonly LinkEntry[],
  pickable: ReadonlySet<string>,
  picked: readonly string[],
): readonly LinkEntry[] {
  const chosen = new Set(picked);

  const kept = links.flatMap((link) =>
    !pickable.has(link.scf_control_id) || chosen.has(link.scf_control_id) ? [entryOf(link)] : [],
  );

  const known = new Set(kept.map((link) => link.scf_control_id));

  return [
    ...kept,
    ...picked.flatMap((scfId) =>
      known.has(scfId) ? [] : [{ scf_control_id: scfId, evidence_code: null }],
    ),
  ];
}
