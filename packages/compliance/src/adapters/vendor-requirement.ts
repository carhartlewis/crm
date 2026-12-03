import type { VendorRequirementStatus } from "@comp/core/compliance";
import { TASK_RULES } from "../tasks.ts";
import { iso, type SignalAdapter, type SignalDraft, summary, versionHash } from "./types.ts";

/**
 * The `vendor_requirement` adapter (spec 9.3 step 5): one source per customer requirement (a
 * CUEC) that a vendor report puts on its customers. Jev links each to an SCF control, with no
 * fallback: an unlinked requirement asks a member for a link. An open requirement fails at
 * medium with no fix-by date, so it never blocks.
 */

export interface VendorRequirementState {
  readonly requirement: {
    readonly id: string;
    readonly vendorId: string;
    readonly vendorDocumentId: string;
    readonly vendorName: string;
    readonly text: string;
    readonly status: VendorRequirementStatus;
    readonly decidedById: string | null;
    readonly decidedAt: Date | null;
  };
}

/** A requirement's text as one comparable line: the same duty in two reports is one Jev answer. */
export const requirementKeyText = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export function vendorRequirementSignals(state: VendorRequirementState): readonly SignalDraft[] {
  const { requirement } = state;

  switch (requirement.status) {
    case "not_applicable":
      return [
        {
          outcome: "void",
          severity: null,
          fixBy: null,
          riskAcceptanceId: null,
          proof: null,
          sourceVersion: "void",
        },
      ];
    case "met":
      return [
        {
          outcome: "pass",
          severity: null,
          fixBy: null,
          riskAcceptanceId: null,
          proof: {
            summary: summary(
              `A member confirmed that ${requirement.vendorName}'s customer requirement is met: ${requirement.text}`,
            ),
            details: {
              requirementId: requirement.id,
              vendorId: requirement.vendorId,
              vendorDocumentId: requirement.vendorDocumentId,
              decidedById: requirement.decidedById,
              decidedAt: requirement.decidedAt ? iso(requirement.decidedAt) : null,
            },
            validUntil: null,
          },
          sourceVersion: `met:${iso(requirement.decidedAt)}`,
        },
      ];
    case "open":
      return [
        {
          outcome: "fail",
          severity: "medium",
          fixBy: null,
          riskAcceptanceId: null,
          proof: null,
          sourceVersion: "open",
        },
      ];
  }
}

export const vendorRequirementAdapter: SignalAdapter<"vendor_requirement", VendorRequirementState> =
  {
    kind: "vendor_requirement",
    events: ["vendor_requirement.decided", "vendor_document.analyzed", "control_link.changed"],
    sourcesOf: (event) => {
      switch (event.type) {
        case "vendor_requirement.decided":
          return [event.subjectId];
        case "control_link.changed":
          return event.payload.sourceKind === "vendor_requirement" ? [event.subjectId] : [];
        default:
          return [];
      }
    },
    related: { "vendor_document.analyzed": "document_requirements" },
    links: {
      by: "jev",
      linkOn: ["vendor_document.analyzed"],
      fallback: null,
      fallbackEvidenceCode: null,
      linkText: (state) => state.requirement.text,
      linkKey: (state) => versionHash([requirementKeyText(state.requirement.text)]),
    },
    signals: vendorRequirementSignals,
    tasks: [TASK_RULES.customer_requirement],
  };
