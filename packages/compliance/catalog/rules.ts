import type { Relationship } from "@comp/core/compliance";

/** The data rules of spec 6.3 that turn one source value into a catalog value. Pure. */

/** The sentence that 19 STRM files hold instead of the requirement text. */
export const PLACEHOLDER_TEXT = "For specific requirement details, buy a licensed copy";

/** The FDE text to store: null for the placeholder sentence, which is never stored or shown. */
export function requirementText(text: string) {
  return text === "" || text.startsWith(PLACEHOLDER_TEXT) ? null : text;
}

/** The FDE name to store: `N/A` (every SOC 2 criterion row) and blank mean no name. */
export function requirementName(name: string) {
  return name === "" || name === "N/A" ? null : name;
}

/** What one STRM row says about its link. */
export type RowRelation =
  | { readonly kind: "link"; readonly relationship: Relationship }
  /** No Relationship: not a link; it leaves `mapped` false when every row says it. */
  | { readonly kind: "none" }
  /** `N/A`: the link is dropped and the requirement kept. */
  | { readonly kind: "drop" };

const RELATIONS = new Map<string, RowRelation>([
  ["Equal", { kind: "link", relationship: "equal" }],
  ["Subset Of", { kind: "link", relationship: "subset_of" }],
  ["Intersects With", { kind: "link", relationship: "intersects_with" }],
  ["No Relationship", { kind: "none" }],
  ["N/A", { kind: "drop" }],
]);

export function rowRelation(text: string): RowRelation {
  const relation = RELATIONS.get(text);

  if (!relation) throw new Error(`unknown STRM relationship "${text}"`);

  return relation;
}

/** A strength cell's text, from a number or from text (51 rows hold `'5'`), as an int 1 to 10. */
export function parseStrength(text: string) {
  const strength = text.trim() === "" ? Number.NaN : Number(text.trim());

  if (!Number.isInteger(strength) || strength < 1 || strength > 10) {
    throw new Error(`strength "${text}" is not an integer from 1 to 10`);
  }

  return strength;
}

/**
 * The strength stored for a link. STRM uses 10 for Equal and Subset Of and at most 8 for
 * Intersects With; the few rows outside that are clamped: Intersects With at 10 becomes 8, Subset
 * Of or Equal at 5 becomes 10.
 */
export function clampStrength(relationship: Relationship, strength: number) {
  if (relationship === "intersects_with" && strength === 10) return 8;

  if (relationship !== "intersects_with" && strength === 5) return 10;

  return strength;
}

const CADENCES = new Map([
  ["Annual", "annual"],
  ["Semi-Annual", "semi_annual"],
  ["Quarterly", "quarterly"],
]);

export function cadenceOf(text: string) {
  if (text === "") return null;

  const cadence = CADENCES.get(text);

  if (!cadence) throw new Error(`unknown cadence "${text}"`);

  return cadence;
}

const PPTDF = new Set(["process", "technology", "data", "people", "facility"]);
const CSF_FUNCTIONS = new Set(["govern", "identify", "protect", "detect", "respond", "recover"]);

export function pptdfOf(text: string) {
  if (text === "") return null;

  const value = text.toLowerCase();

  if (!PPTDF.has(value)) throw new Error(`unknown PPTDF "${text}"`);

  return value;
}

export function csfFunctionOf(text: string) {
  if (text === "") return null;

  const value = text.toLowerCase();

  if (!CSF_FUNCTIONS.has(value)) throw new Error(`unknown NIST CSF function "${text}"`);

  return value;
}

/** An assessment objective's rigor: 1 to 3, or null for another rigor such as `NIST 800-171`. */
export function rigorOf(text: string) {
  return /^[1-3]$/.test(text) ? Number(text) : null;
}

/** The likelihood links that are imported; `Unlikely` is not (spec 5.1). */
export function likelihoodOf(text: string) {
  switch (text) {
    case "Likely":
      return "likely";
    case "Possible":
      return "possible";
    case "Unlikely":
      return null;
    default:
      throw new Error(`unknown likelihood "${text}"`);
  }
}

/** The control a control refines: `GOV-03` for `GOV-03.1`, null for `GOV-03`. */
export function parentControlId(id: string) {
  const dot = id.lastIndexOf(".");

  return dot === -1 ? null : id.slice(0, dot);
}

/** The baseline columns of the SCF sheet, by folded header. */
export const BASELINES = new Map([
  ["SCF SCRMS", "scrms"],
  ["SCF CORE AI-Enabled Operations", "ai_enabled_operations"],
  ["SCF CORE AI Model Deployment", "ai_model_deployment"],
  ["SCF CORE ESP Level 1 Foundational", "esp_l1"],
  ["SCF CORE ESP Level 2 Critical Infrastructure", "esp_l2"],
  ["SCF CORE ESP Level 3 Advanced Threats", "esp_l3"],
  ["SCF CORE Fundamentals", "core_fundamentals"],
  ["SCF CORE Mergers, Acquisitions & Divestitures (MA&D)", "mad"],
  ["SCF CORE MSO Level 1 Initial Public Draft", "mso_l1"],
  ["SCF CORE MSO Level 2 Initial Public Draft", "mso_l2"],
  ["SCF CORE MSO Level 3 Initial Public Draft", "mso_l3"],
]);
