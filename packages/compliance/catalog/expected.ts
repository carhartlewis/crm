import type { CatalogCounts, FocalDocumentStats } from "./rows.ts";

/** The counts a release must reach to publish (spec 5.1 and 6.5), by SCF and STRM version. */

export interface ExpectedCounts {
  /** Exact table counts; a table that is not listed has no fixed count. */
  readonly tables: Partial<CatalogCounts>;
  /** Focal documents that have a STRM file. */
  readonly documents: number;
  /** The phase 1 focal documents, as the 6.5 table states them. */
  readonly focal: Readonly<Record<string, FocalDocumentStats>>;
  /** SCF controls that each supported framework reaches through its links. */
  readonly frameworkControls: Readonly<Record<string, number>>;
}

export const EXPECTED_2026_3: ExpectedCounts = {
  tables: {
    scf_domain: 34,
    scf_control: 1591,
    scf_assessment_objective: 6446,
    scf_evidence_request: 422,
    scf_evidence_request_control: 1184,
    scf_risk: 65,
    scf_control_risk: 21908,
    scf_threat: 45,
    scf_control_threat: 39334,
    scf_framework: 270,
  },
  documents: 268,
  focal: {
    "general-aicpa-tsc-2017": {
      rows: 1470,
      requirements: 400,
      mapped: 399,
      controls: 407,
      equal: 29,
      subsetOf: 90,
      intersectsWith: 1350,
      none: 1,
    },
    "general-iso-27001-2022": {
      rows: 329,
      requirements: 161,
      mapped: 148,
      controls: 51,
      equal: 0,
      subsetOf: 60,
      intersectsWith: 256,
      none: 13,
    },
    "general-iso-27002-2022": {
      rows: 515,
      requirements: 106,
      mapped: 96,
      controls: 314,
      equal: 17,
      subsetOf: 53,
      intersectsWith: 435,
      none: 10,
    },
    "usa-federal-law-hipaa-security-rule-2013": {
      rows: 270,
      requirements: 131,
      mapped: 87,
      controls: 137,
      equal: 20,
      subsetOf: 74,
      intersectsWith: 132,
      none: 44,
    },
    "emea-eu-gdpr-2016": {
      rows: 513,
      requirements: 499,
      mapped: 228,
      controls: 43,
      equal: 2,
      subsetOf: 52,
      intersectsWith: 188,
      none: 271,
    },
  },
  frameworkControls: {
    soc2: 407,
    iso27001: 328,
    "hipaa-security": 137,
    gdpr: 43,
    // Wave 2 (spec 6.5).
    "pci-dss": 369,
    "nist-csf": 251,
    "nist-800-53": 776,
    "nist-800-171": 414,
    "cmmc-l2": 200,
    "cis-csc": 242,
    ccpa: 259,
    "eu-ai-act": 121,
    dora: 106,
    nis2: 70,
    "cyber-essentials": 27,
    iso27701: 59,
    iso42001: 149,
  },
};

/** The expected counts for a release's versions, or null when none are recorded. */
export function expectedFor(scfVersion: string, strmVersion: string) {
  return scfVersion === "2026.3" && strmVersion === "2026.3" ? EXPECTED_2026_3 : null;
}
