import { Schema } from "effect";
import type { FocalDocument, RequirementRow } from "./rows.ts";

/**
 * The AICPA Trust Services Criteria (spec 6.1): `sources/aicpa/tsc-2017.json`, one entry per SOC
 * 2 requirement, keyed by its STRM FDE #. SOC 2 takes its names and text from it (6.3).
 */

export const SOC2_FDI = "general-aicpa-tsc-2017";

export const AICPA_FILE = "aicpa/tsc-2017.json";

export const AicpaCriterion = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty()),
  name: Schema.String.check(Schema.isNonEmpty()),
  text: Schema.String.check(Schema.isNonEmpty()),
});

export type AicpaCriterion = typeof AicpaCriterion.Type;

export const AicpaCriteria = Schema.Array(AicpaCriterion);

export const decodeAicpa = Schema.decodeUnknownSync(AicpaCriteria);

/**
 * SOC 2 with the AICPA names and text. Every requirement needs an entry and every entry a
 * requirement; anything else fails, naming the ids.
 */
export function joinAicpa(
  document: FocalDocument,
  criteria: readonly AicpaCriterion[],
): FocalDocument {
  const byId = new Map<string, AicpaCriterion>();

  for (const criterion of criteria) {
    if (byId.has(criterion.id)) throw new Error(`${AICPA_FILE}: repeated id ${criterion.id}`);

    byId.set(criterion.id, criterion);
  }

  const codes = new Set(document.requirements.map((requirement) => requirement.sourceId ?? ""));
  const unmatched = criteria.filter((criterion) => !codes.has(criterion.id));

  if (unmatched.length > 0) {
    throw new Error(
      `${AICPA_FILE}: no SOC 2 FDE # for ${unmatched.map((criterion) => criterion.id).join(", ")}`,
    );
  }

  const missing = document.requirements.filter(
    (requirement) => !byId.has(requirement.sourceId ?? ""),
  );

  if (missing.length > 0) {
    throw new Error(
      `${AICPA_FILE}: no entry for ${missing.map((requirement) => requirement.sourceId).join(", ")}`,
    );
  }

  const requirements = document.requirements.map((requirement): RequirementRow => {
    const criterion = byId.get(requirement.sourceId ?? "");

    return criterion
      ? { ...requirement, name: criterion.name, text: criterion.text, textSource: "aicpa" }
      : requirement;
  });

  return { ...document, requirements };
}
