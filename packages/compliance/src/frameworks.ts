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
  /** How a code names its parent: `soc2` for points of focus, `structural` for the others. */
  readonly codeRule: CodeRule;
}

/** The parent code rules. A new framework names one, or adds one with a test (spec 6.5). */
export type CodeRule = "soc2" | "structural";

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
    codeRule: "soc2",
  },
  {
    key: "iso27001",
    name: "ISO 27001:2022",
    fdis: ["general-iso-27001-2022", "general-iso-27002-2022"],
    scoreUnit: "leaf",
    codePrefix: { "general-iso-27002-2022": "A." },
    codeRule: "structural",
  },
  {
    key: "hipaa-security",
    name: "HIPAA Security Rule",
    fdis: ["usa-federal-law-hipaa-security-rule-2013"],
    scoreUnit: "leaf",
    codeRule: "structural",
  },
  {
    key: "gdpr",
    name: "GDPR",
    fdis: ["emea-eu-gdpr-2016"],
    scoreUnit: "leaf",
    codeRule: "structural",
  },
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

/** The supported framework that copies this FDI, or undefined. */
export function frameworkOfFdi(fdi: string): SupportedFramework | undefined {
  return FRAMEWORKS.find((framework) => framework.fdis.some((candidate) => candidate === fdi));
}

/**
 * The codes a code may hang under, nearest first: the code without its last group. A group is a
 * bracketed suffix (`4.2(a)` → `4.2`, `§ 164.308(a)` → `§ 164.308`) or a dotted number (`6.1.2`
 * → `6.1`, `Article 5.1` → `Article 5`). An ISO `N.0` heading is no code's parent: Annex A scores
 * `3.0` beside `3.1` and `3.2` (spec 6.5).
 */
function structuralCandidates(code: string) {
  const candidates: string[] = [];
  let rest = code;

  for (;;) {
    const match = /^(.*?)(?:\([^()]*\)|\.[0-9A-Za-z]+)$/.exec(rest);
    const head = match?.[1];

    if (!head || head === rest) break;

    candidates.push(head);
    rest = head;
  }

  return candidates;
}

/**
 * The structural rule: the nearest shorter code that exists in the document, skipping missing
 * levels (`9.2.1(a)(1)` → `9.2.1` when `9.2.1(a)` is not a requirement).
 */
export function structuralParent(code: string, codes: ReadonlySet<string>) {
  return structuralCandidates(code).find((candidate) => codes.has(candidate)) ?? null;
}

/** The SOC 2 rule: a point of focus hangs under its criterion; a criterion has no parent. */
export function soc2Parent(code: string, codes: ReadonlySet<string>) {
  const pof = code.indexOf("-POF");

  if (pof === -1) return null;

  const criterion = code.slice(0, pof);

  return codes.has(criterion) ? criterion : null;
}

const CODE_RULES: Readonly<
  Record<CodeRule, (code: string, codes: ReadonlySet<string>) => string | null>
> = {
  soc2: soc2Parent,
  structural: structuralParent,
};

/**
 * The parent of a requirement code within its focal document (`codes` holds every code of the
 * document): the rule of the framework that copies the FDI, else the structural rule.
 */
export function parentCodeFor(fdi: string, code: string, codes: ReadonlySet<string>) {
  const rule = frameworkOfFdi(fdi)?.codeRule ?? "structural";

  return CODE_RULES[rule](code, codes);
}

/** The code a member reads: the source code with the focal document's prefix (`A.5.15`). */
export function displayCode(framework: SupportedFramework, fdi: string, code: string) {
  return `${framework.codePrefix?.[fdi] ?? ""}${code}`;
}

/** One requirement of a framework, as the scored rule reads it. */
export interface ScoredInput {
  /** Unique within the framework, such as the catalog id. */
  readonly id: string;
  /** The code, such as `CC6.1` or `A.5.15`. */
  readonly code: string;
  /** The id of its parent requirement, or null. */
  readonly parentId: string | null;
  readonly mapped: boolean;
}

/**
 * The requirements that count in the score (spec 7.3), by id. Only mapped requirements count.
 * `leaf`: a requirement that no other mapped requirement hangs under, at any depth. `criterion`
 * (SOC 2): a criterion, not a point of focus, whose profile is in `profiles`.
 */
export function scoredRequirementIds(
  framework: SupportedFramework,
  requirements: readonly ScoredInput[],
  profiles: readonly Soc2Profile[] = [],
) {
  const scored = new Set<string>();

  if (framework.scoreUnit === "criterion") {
    for (const requirement of requirements) {
      const profile = soc2ProfileOf(requirement.code);

      if (
        requirement.mapped &&
        !isPointOfFocus(requirement.code) &&
        profile !== null &&
        (profile === "security" || profiles.includes(profile))
      ) {
        scored.add(requirement.id);
      }
    }

    return scored;
  }

  const parents = new Map(
    requirements.map((requirement) => [requirement.id, requirement.parentId]),
  );

  const hasMappedDescendant = new Set<string>();

  for (const requirement of requirements) {
    if (!requirement.mapped) continue;

    const visited = new Set<string>([requirement.id]);
    let parent = requirement.parentId;

    while (parent !== null && !visited.has(parent)) {
      visited.add(parent);
      hasMappedDescendant.add(parent);
      parent = parents.get(parent) ?? null;
    }
  }

  for (const requirement of requirements) {
    if (requirement.mapped && !hasMappedDescendant.has(requirement.id)) scored.add(requirement.id);
  }

  return scored;
}
