import {
  displayCode,
  FRAMEWORKS,
  parentCodeFor,
  type ScoredInput,
  scoredRequirementIds,
  SOC2_PROFILES,
  type Soc2Profile,
  type SupportedFramework,
} from "@comp/compliance/frameworks";
import type { EvidenceFrequency } from "@comp/core/compliance";

/**
 * The pure part of adoption (spec 6.6): catalog rows to workspace rows. `Compliance.ts` reads the
 * catalog and writes these rows in one transaction.
 */

export interface CatalogRequirement {
  /** `scf_requirement.id`: `<fdi>:<source id>[:<occurrence>]`. */
  readonly id: string;
  readonly frameworkId: string;
  readonly sourceId: string | null;
  readonly name: string | null;
  readonly text: string | null;
  readonly sort: number;
  readonly mapped: boolean;
}

export interface RequirementRow {
  readonly catalogId: string;
  readonly code: string;
  readonly name: string | null;
  readonly text: string | null;
  readonly parentCode: string | null;
  readonly sort: number;
  readonly mapped: boolean;
  readonly scored: boolean;
}

/** The source code of a catalog requirement: its source id, else the middle of its id. */
const sourceCode = (requirement: Pick<CatalogRequirement, "id" | "frameworkId" | "sourceId">) =>
  requirement.sourceId ??
  requirement.id.slice(requirement.frameworkId.length + 1).split(":")[0] ??
  "";

/** The code adoption gives a catalog requirement, such as `CC6.1` or `A.5.15`. */
export const catalogCodeOf = (
  framework: SupportedFramework,
  requirement: Pick<CatalogRequirement, "id" | "frameworkId" | "sourceId">,
) => displayCode(framework, requirement.frameworkId, sourceCode(requirement));

/** Rows apart for each focal document of a framework, so ISO 27001 lists before Annex A. */
const DOCUMENT_SORT = 1_000_000;

/**
 * The requirement rows of a framework: display codes, parents by the framework's code rule, and
 * `scored` by its score unit and, for SOC 2, the profiles in scope.
 */
export function requirementRows(
  framework: SupportedFramework,
  catalog: readonly CatalogRequirement[],
  profiles: readonly Soc2Profile[],
): RequirementRow[] {
  const byDocument = new Map<string, CatalogRequirement[]>();

  for (const requirement of catalog) {
    const list = byDocument.get(requirement.frameworkId) ?? [];

    list.push(requirement);
    byDocument.set(requirement.frameworkId, list);
  }

  const rows: (RequirementRow & { readonly parentId: string | null })[] = [];

  for (const [index, fdi] of framework.fdis.entries()) {
    const requirements = (byDocument.get(fdi) ?? []).toSorted((a, b) => a.sort - b.sort);
    const codes = new Set(requirements.map(sourceCode));
    const idOfCode = new Map<string, string>();

    for (const requirement of requirements) {
      if (!idOfCode.has(sourceCode(requirement)))
        idOfCode.set(sourceCode(requirement), requirement.id);
    }

    for (const requirement of requirements) {
      const code = sourceCode(requirement);
      const parent = parentCodeFor(fdi, code, codes);

      rows.push({
        catalogId: requirement.id,
        code: catalogCodeOf(framework, requirement),
        name: requirement.name,
        text: requirement.text,
        parentCode: parent === null ? null : displayCode(framework, fdi, parent),
        parentId: parent === null ? null : (idOfCode.get(parent) ?? null),
        sort: index * DOCUMENT_SORT + requirement.sort,
        mapped: requirement.mapped,
        scored: false,
      });
    }
  }

  const scored = scoredRequirementIds(
    framework,
    rows.map(
      (row): ScoredInput => ({
        id: row.catalogId,
        code: row.code,
        parentId: row.parentId,
        mapped: row.mapped,
      }),
    ),
    profiles,
  );

  return rows.map(
    (row): RequirementRow => ({
      catalogId: row.catalogId,
      code: row.code,
      name: row.name,
      text: row.text,
      parentCode: row.parentCode,
      sort: row.sort,
      mapped: row.mapped,
      scored: scored.has(row.catalogId),
    }),
  );
}

/** The profiles a SOC 2 adoption keeps: the picked ones plus `security`, in catalog order. */
export function adoptedProfiles(
  framework: SupportedFramework,
  picked: readonly Soc2Profile[] | undefined,
): Soc2Profile[] | null {
  if (!framework.profiles) return picked && picked.length > 0 ? null : [];

  return SOC2_PROFILES.filter(
    (profile) => profile === "security" || (picked ?? []).includes(profile),
  );
}

/** A control as adoption reads it, for its evidence items. */
export interface AdoptedControl {
  readonly id: string;
  readonly scfId: string;
  readonly name: string;
  readonly description: string;
  readonly question: string | null;
  readonly cadence: string | null;
}

export interface CatalogEvidenceRequest {
  readonly id: string;
  readonly artifact: string;
  readonly description: string;
}

export interface EvidenceRow {
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly frequency: EvidenceFrequency;
  readonly controlIds: readonly string[];
}

/** Shortest first: an item takes the shortest cadence of its controls. */
export const FREQUENCY_RANK: Readonly<Record<EvidenceFrequency, number>> = {
  monthly: 1,
  quarterly: 2,
  semi_annual: 3,
  yearly: 4,
  once: 5,
};

/** A control cadence as an evidence frequency: annual is yearly, and so on; none is yearly. */
function frequencyOf(cadence: string | null): EvidenceFrequency {
  switch (cadence) {
    case "semi_annual":
      return "semi_annual";
    case "quarterly":
      return "quarterly";
    default:
      return "yearly";
  }
}

const shortest = (frequencies: readonly EvidenceFrequency[]) =>
  frequencies.reduce<EvidenceFrequency>(
    (best, frequency) => (FREQUENCY_RANK[frequency] < FREQUENCY_RANK[best] ? frequency : best),
    "yearly",
  );

/** The code of a control's attestation item. */
export const attestationCode = (scfId: string) => `ATT-${scfId}`;

/**
 * The evidence items of adopted controls: each ERL item that names one of them, and one
 * `ATT-<scf id>` attestation item, from the control question, for a control with no ERL item.
 */
export function evidenceRows(
  controls: readonly AdoptedControl[],
  requests: readonly CatalogEvidenceRequest[],
  links: readonly { readonly erlId: string; readonly scfId: string }[],
): EvidenceRow[] {
  const bySCF = new Map(controls.map((control) => [control.scfId, control]));
  const covered = new Set<string>();
  const rows: EvidenceRow[] = [];

  for (const request of requests.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const served = links
      .filter((link) => link.erlId === request.id)
      .flatMap((link) => {
        const control = bySCF.get(link.scfId);

        return control ? [control] : [];
      });

    if (served.length === 0) continue;

    for (const control of served) covered.add(control.scfId);

    rows.push({
      code: request.id,
      name: request.artifact,
      description: request.description,
      frequency: shortest(served.map((control) => frequencyOf(control.cadence))),
      controlIds: [...new Set(served.map((control) => control.id))],
    });
  }

  for (const control of controls.toSorted((a, b) => a.scfId.localeCompare(b.scfId))) {
    if (covered.has(control.scfId)) continue;

    rows.push({
      code: attestationCode(control.scfId),
      name: `${control.scfId} ${control.name} attestation`,
      description: control.question ?? control.description,
      frequency: frequencyOf(control.cadence),
      controlIds: [control.id],
    });
  }

  return rows;
}

export interface SupportedInfo {
  readonly key: string;
  readonly name: string;
  readonly fdis: readonly string[];
  readonly scoreUnit: SupportedFramework["scoreUnit"];
  readonly profiles?: readonly Soc2Profile[];
}

/** The frameworks this server can adopt, with SOC 2's profiles. */
export function supportedFrameworks(): SupportedInfo[] {
  return FRAMEWORKS.map(
    (framework: SupportedFramework): SupportedInfo =>
      framework.profiles
        ? {
            key: framework.key,
            name: framework.name,
            fdis: framework.fdis,
            scoreUnit: framework.scoreUnit,
            profiles: SOC2_PROFILES,
          }
        : {
            key: framework.key,
            name: framework.name,
            fdis: framework.fdis,
            scoreUnit: framework.scoreUnit,
          },
  );
}
