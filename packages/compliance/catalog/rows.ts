import type { Relationship } from "@comp/core/compliance";

/**
 * The rows of one catalog release, one interface per `scf_*` table (spec 5.1). Field names are
 * the Prisma field names, so the publisher inserts them as they are; `release_id` is added
 * there. Order is the source order, which keeps the output and the lock stable.
 */

export interface DomainRow {
  readonly code: string;
  readonly name: string;
  readonly principle: string;
  readonly intent: string;
  readonly sort: number;
}

export interface ControlRow {
  readonly id: string;
  readonly domainCode: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly description: string;
  readonly question: string | null;
  readonly weight: number;
  readonly pptdf: string | null;
  readonly csfFunction: string | null;
  readonly cadence: string | null;
  readonly scrmTiers: readonly number[];
  readonly riskIfMissing: string | null;
  readonly compensatingIds: readonly string[];
  /** The six maturity level texts, 0 to 5. */
  readonly maturity: readonly string[];
  readonly baselines: readonly string[];
  readonly orphaned: boolean;
  readonly legacyIds: readonly string[];
}

export interface AliasRow {
  readonly legacyId: string;
  readonly controlId: string;
  readonly kind: "renumbered" | "merged";
}

export interface ObjectiveRow {
  readonly id: string;
  readonly controlId: string;
  readonly text: string;
  readonly parameters: string | null;
  readonly pptdf: string | null;
  readonly rigor: number | null;
  readonly origins: readonly string[];
  readonly reciprocal: readonly string[];
}

export interface EvidenceRequestRow {
  readonly id: string;
  readonly area: string;
  readonly artifact: string;
  readonly description: string;
}

export interface EvidenceRequestControlRow {
  readonly erlId: string;
  readonly controlId: string;
}

export interface RiskRow {
  readonly id: string;
  readonly grouping: string;
  readonly name: string;
  readonly description: string;
  readonly csfFunction: string | null;
}

export interface ThreatRow {
  readonly id: string;
  readonly kind: "natural" | "man_made";
  readonly grouping: string;
  readonly name: string;
  readonly description: string;
}

export type Likelihood = "likely" | "possible";

export interface ControlRiskRow {
  readonly controlId: string;
  readonly riskId: string;
  readonly likelihood: Likelihood;
}

export interface ControlThreatRow {
  readonly controlId: string;
  readonly threatId: string;
  readonly likelihood: Likelihood;
}

export interface FrameworkRow {
  /** The FDI. */
  readonly id: string;
  readonly name: string;
  readonly geography: string | null;
  readonly source: string | null;
  readonly publisherUrl: string | null;
  readonly columnHeader: string | null;
}

export type TextSource = "strm" | "aicpa";

export interface RequirementRow {
  readonly id: string;
  readonly frameworkId: string;
  readonly sourceId: string | null;
  readonly name: string | null;
  readonly text: string | null;
  readonly parentSourceId: string | null;
  readonly sort: number;
  readonly textSource: TextSource;
  readonly mapped: boolean;
  readonly contentSha256: string;
}

export interface RequirementControlRow {
  readonly requirementId: string;
  readonly controlId: string;
  readonly relationship: Relationship;
  readonly strength: number;
  readonly notes: string | null;
}

/** What the SCF workbook gives. */
export interface ScfCatalog {
  readonly scfVersion: string;
  readonly domains: readonly DomainRow[];
  readonly controls: readonly ControlRow[];
  readonly aliases: readonly AliasRow[];
  readonly objectives: readonly ObjectiveRow[];
  readonly evidenceRequests: readonly EvidenceRequestRow[];
  readonly evidenceRequestControls: readonly EvidenceRequestControlRow[];
  readonly risks: readonly RiskRow[];
  readonly controlRisks: readonly ControlRiskRow[];
  readonly threats: readonly ThreatRow[];
  readonly controlThreats: readonly ControlThreatRow[];
  readonly frameworks: readonly FrameworkRow[];
}

/** Counts of one focal document, as the 6.5 table states them. */
export type FocalDocumentStats = {
  readonly rows: number;
  readonly requirements: number;
  readonly mapped: number;
  readonly controls: number;
  readonly equal: number;
  readonly subsetOf: number;
  readonly intersectsWith: number;
  readonly none: number;
};

/** What one STRM workbook gives, after the data rules of 6.3. */
export interface FocalDocument {
  readonly fdi: string;
  readonly file: string;
  readonly requirements: readonly RequirementRow[];
  readonly links: readonly RequirementControlRow[];
  readonly stats: FocalDocumentStats;
  /** Rows whose relationship is `N/A`: their link is dropped (6.3). */
  readonly droppedLinks: number;
  /** Repeated (requirement, control) pairs, of which one is kept (6.3). */
  readonly duplicateLinks: number;
  readonly clamped: number;
  readonly placeholderTexts: number;
}

/** A whole release, ready to validate, write and publish. */
export interface CatalogRelease extends ScfCatalog {
  readonly strmVersion: string;
  readonly requirements: readonly RequirementRow[];
  readonly requirementControls: readonly RequirementControlRow[];
  readonly documents: readonly FocalDocument[];
  /** Whether SOC 2's names and text came from the AICPA file. */
  readonly aicpa: boolean;
}

/** Row counts by table, in insert order: parents first. */
export type CatalogCounts = {
  readonly scf_domain: number;
  readonly scf_control: number;
  readonly scf_control_alias: number;
  readonly scf_assessment_objective: number;
  readonly scf_evidence_request: number;
  readonly scf_evidence_request_control: number;
  readonly scf_risk: number;
  readonly scf_control_risk: number;
  readonly scf_threat: number;
  readonly scf_control_threat: number;
  readonly scf_framework: number;
  readonly scf_requirement: number;
  readonly scf_requirement_control: number;
};

export function countsOf(release: CatalogRelease): CatalogCounts {
  return {
    scf_domain: release.domains.length,
    scf_control: release.controls.length,
    scf_control_alias: release.aliases.length,
    scf_assessment_objective: release.objectives.length,
    scf_evidence_request: release.evidenceRequests.length,
    scf_evidence_request_control: release.evidenceRequestControls.length,
    scf_risk: release.risks.length,
    scf_control_risk: release.controlRisks.length,
    scf_threat: release.threats.length,
    scf_control_threat: release.controlThreats.length,
    scf_framework: release.frameworks.length,
    scf_requirement: release.requirements.length,
    scf_requirement_control: release.requirementControls.length,
  };
}
