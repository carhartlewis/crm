import type { FindingResolvedBy, FindingStatus, Severity } from "@comp/core/compliance";
import { addDays } from "../state.ts";
import { SLA_DAYS } from "../tasks.ts";
import { iso, type SignalAdapter, type SignalDraft, summary } from "./types.ts";

/**
 * The `vendor_finding` adapter (spec 9.1.6): one source per finding of a vendor scan. Its
 * controls come from `source_control_link` rows that Jev (or a member) picks; with no link, the
 * finding counts against `VPM-06` ("Vulnerability Remediation Process"). A person's close is not
 * proof: only a full scan that saw an explicit PASS sets `verified_absent`, and only that gives a
 * fix proof.
 */

/** The control a finding counts against when Jev links nothing, and the ERL item a fix proves. */
export const FINDING_FALLBACK = { control: "VPM-06", evidenceCode: "E-VPM-09" } as const;

/** Days a member has to renew or fix after a `wont_fix` acceptance on a high finding lapses. */
export const LAPSED_ACCEPTANCE_DAYS = 7;

export interface VendorFindingState {
  readonly finding: {
    readonly id: string;
    readonly provider: string;
    readonly accountKey: string;
    readonly region: string;
    readonly checkId: string;
    readonly checkTitle: string;
    readonly service: string | null;
    readonly resourceId: string;
    readonly resourceKind: string | null;
    readonly severity: Severity;
    readonly status: FindingStatus;
    readonly resolvedBy: FindingResolvedBy | null;
    readonly suppressed: boolean;
    readonly verifiedAbsent: boolean;
    readonly verifiedAt: Date | null;
    readonly verifiedScanId: string | null;
    readonly fixAppliedAt: Date | null;
    readonly firstFoundAt: Date;
  };
  /** The newest acceptance of the finding's risk (a `wont_fix`), or none. */
  readonly acceptance: {
    readonly id: string;
    readonly expiresAt: Date;
    readonly revokedAt: Date | null;
  } | null;
}

const PROVIDER_NAMES = new Map([
  ["aws", "AWS"],
  ["gcp", "Google Cloud"],
  ["azure", "Azure"],
  ["github", "GitHub"],
  ["m365", "Microsoft 365"],
  ["googleworkspace", "Google Workspace"],
]);

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** A day as people write it, such as `2 Nov 2026` (UTC). */
export const dayOf = (date: Date) =>
  `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;

/** "AWS check s3_bucket_public_access_block failed on arn:aws:s3:::invoices from 2 Nov 2026." */
export function fixProofSummary(finding: VendorFindingState["finding"], verifiedAt: Date) {
  const provider = PROVIDER_NAMES.get(finding.provider) ?? finding.provider;

  return summary(
    `${provider} check ${finding.checkId} failed on ${finding.resourceId} from ${dayOf(finding.firstFoundAt)}. A full scan on ${dayOf(verifiedAt)} confirms the fix.`,
  );
}

/** A finding's fix-by date: its first sighting plus its severity's SLA, or none. */
export function findingFixBy(severity: Severity, firstFoundAt: Date) {
  const days = SLA_DAYS[severity];

  return days === null ? null : addDays(firstFoundAt, days);
}

const draft = (values: Omit<SignalDraft, "scfControlId">): SignalDraft => values;

/** The outcome of a finding, the first row of the 9.1.6 table that matches. */
export function vendorFindingSignals(state: VendorFindingState, now: Date): readonly SignalDraft[] {
  const { finding, acceptance } = state;

  if (finding.suppressed || finding.status === "false_positive") {
    return [
      draft({
        outcome: "void",
        severity: null,
        fixBy: null,
        riskAcceptanceId: null,
        proof: null,
        sourceVersion: "void",
      }),
    ];
  }

  if (finding.status === "wont_fix") {
    const high = finding.severity === "critical" || finding.severity === "high";
    const live = acceptance !== null && acceptance.revokedAt === null && acceptance.expiresAt > now;

    if (!high || live) {
      return [
        draft({
          outcome: "accepted",
          severity: finding.severity,
          fixBy: null,
          riskAcceptanceId: acceptance?.id ?? null,
          proof: null,
          sourceVersion: `accepted:${acceptance?.id ?? "none"}`,
        }),
      ];
    }

    // The acceptance expired or was revoked: the block comes back after a short grace.
    const ended = acceptance
      ? acceptance.revokedAt !== null && acceptance.revokedAt < acceptance.expiresAt
        ? acceptance.revokedAt
        : acceptance.expiresAt
      : null;

    const fixBy = ended
      ? addDays(ended, LAPSED_ACCEPTANCE_DAYS)
      : findingFixBy(finding.severity, finding.firstFoundAt);

    return [
      draft({
        outcome: "fail",
        severity: finding.severity,
        fixBy,
        riskAcceptanceId: null,
        proof: null,
        sourceVersion: `lapsed:${acceptance?.id ?? "none"}:${iso(fixBy)}`,
      }),
    ];
  }

  if (finding.verifiedAbsent && finding.verifiedAt !== null && finding.status === "resolved") {
    const verifiedAt = finding.verifiedAt;

    return [
      draft({
        outcome: "pass",
        severity: null,
        fixBy: null,
        riskAcceptanceId: null,
        proof: {
          summary: fixProofSummary(finding, verifiedAt),
          details: {
            findingId: finding.id,
            checkId: finding.checkId,
            resourceId: finding.resourceId,
            firstFoundAt: iso(finding.firstFoundAt),
            fixAppliedAt: finding.fixAppliedAt ? iso(finding.fixAppliedAt) : null,
            verifiedAt: iso(verifiedAt),
            scanId: finding.verifiedScanId,
            before: "FAIL",
            after: "PASS",
          },
          // The control's cadence from the verification decides (7.0), not from when the hub
          // got to it.
          validUntil: null,
          collectedAt: verifiedAt,
        },
        // A fix that a later scan undoes, and a new fix, give two proofs.
        sourceVersion: `verified:${iso(verifiedAt)}`,
      }),
    ];
  }

  // Open, in progress, or resolved without a scan's proof.
  const fixBy = findingFixBy(finding.severity, finding.firstFoundAt);

  return [
    draft({
      outcome: "fail",
      severity: finding.severity,
      fixBy,
      riskAcceptanceId: null,
      proof: null,
      sourceVersion: `fail:${finding.severity}:${iso(fixBy)}`,
    }),
  ];
}

/** What Jev reads about a finding: the check, never the account, resource name, tag or ARN. */
export function findingLinkText(state: VendorFindingState) {
  const { finding } = state;

  return [
    finding.checkTitle,
    finding.checkId.replaceAll("_", " "),
    finding.service ?? "",
    finding.resourceKind ?? "",
  ]
    .filter((part) => part.trim() !== "")
    .join(" | ");
}

export const vendorFindingAdapter: SignalAdapter<"vendor_finding", VendorFindingState> = {
  kind: "vendor_finding",
  events: [
    "vendor_finding.found",
    "vendor_finding.reopened",
    "vendor_finding.fix_verified",
    "vendor_finding.status_changed",
    "vendor_scan.completed",
    "control_link.changed",
    "risk.accepted",
    "risk_acceptance.expired",
  ],
  sourcesOf: (event) => {
    switch (event.type) {
      case "vendor_finding.found":
      case "vendor_finding.reopened":
      case "vendor_finding.fix_verified":
      case "vendor_finding.status_changed":
        return [event.subjectId];
      case "control_link.changed":
        return event.payload.sourceKind === "vendor_finding" ? [event.subjectId] : [];
      default:
        return [];
    }
  },
  related: {
    "vendor_scan.completed": "scan_findings",
    "risk.accepted": "risk_findings",
    "risk_acceptance.expired": "risk_findings",
  },
  links: {
    by: "jev",
    linkOn: ["vendor_finding.found"],
    fallback: FINDING_FALLBACK.control,
    fallbackEvidenceCode: FINDING_FALLBACK.evidenceCode,
    linkText: findingLinkText,
    linkKey: (state) => `${state.finding.provider}:${state.finding.checkId}`,
  },
  signals: vendorFindingSignals,
};
