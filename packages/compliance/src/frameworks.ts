import {
  SCORE_UNITS,
  SOC2_PROFILES,
  type ScoreUnit,
  type Soc2Profile,
} from "@comp/core/compliance";

/**
 * The frameworks a workspace can adopt (spec 6.5). A framework is one or two STRM focal
 * documents, named by their FDI. Adding a framework is one entry here plus a test of its parent
 * code rule (8.10). Client-safe.
 */

export { SCORE_UNITS, SOC2_PROFILES, type ScoreUnit, type Soc2Profile };

export interface SupportedFramework {
  /** The product key, stored as `framework.key`. Never renamed. */
  readonly key: string;
  readonly name: string;
  /** The focal documents it copies, in display order. */
  readonly fdis: readonly string[];
  readonly scoreUnit: ScoreUnit;
  /** SOC 2 only: the code prefix of each profile's criteria. */
  readonly profiles?: Readonly<Record<Soc2Profile, string>>;
  /** A prefix for the display codes of one focal document, such as `A.` for ISO 27002. */
  readonly codePrefix?: Readonly<Record<string, string>>;
}

export const FRAMEWORKS = [
  {
    key: "soc2",
    name: "SOC 2",
    fdis: ["general-aicpa-tsc-2017"],
    scoreUnit: "criterion",
    profiles: {
      security: "CC",
      availability: "A1",
      confidentiality: "C1",
      processing_integrity: "PI1",
      privacy: "P",
    },
  },
  {
    key: "iso27001",
    name: "ISO 27001:2022",
    fdis: ["general-iso-27001-2022", "general-iso-27002-2022"],
    scoreUnit: "leaf",
    codePrefix: { "general-iso-27002-2022": "A." },
  },
  {
    key: "hipaa-security",
    name: "HIPAA Security Rule",
    fdis: ["usa-federal-law-hipaa-security-rule-2013"],
    scoreUnit: "leaf",
  },
  { key: "gdpr", name: "GDPR", fdis: ["emea-eu-gdpr-2016"], scoreUnit: "leaf" },
] as const satisfies readonly SupportedFramework[];

export type FrameworkKey = (typeof FRAMEWORKS)[number]["key"];

export const FRAMEWORK_KEYS = FRAMEWORKS.map((framework) => framework.key);

export function isFrameworkKey(value: string): value is FrameworkKey {
  return FRAMEWORKS.some((framework) => framework.key === value);
}

/** The supported framework with this key, or undefined. */
export function frameworkByKey(key: string): SupportedFramework | undefined {
  return FRAMEWORKS.find((framework) => framework.key === key);
}

/**
 * The profile a SOC 2 code belongs to, from its prefix: `CC6.1` is security, `PI1.2` processing
 * integrity, `P4.1` privacy. `PI1` is tested before `P`, because both start with `P` (6.6).
 * Null for a code no profile claims.
 */
export function soc2ProfileOf(code: string): Soc2Profile | null {
  return SOC2_PROFILES.find((profile) => code.startsWith(FRAMEWORKS[0].profiles[profile])) ?? null;
}

/** Whether a SOC 2 code is a point of focus (`CC6.1-POF3`), which never counts in the score. */
export function isPointOfFocus(code: string) {
  return code.includes("-POF");
}
