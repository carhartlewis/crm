import type { ControlEvidenceStatus, ControlStatus, Relationship } from "@comp/core/compliance";

/**
 * The framework score (spec 7.1 to 7.3). Pure and client-safe: Overview and the framework sheet
 * call it on synced rows in render, and the API tools and `ScoreWriter` on rows read in a
 * transaction, so every reader shows the same number.
 */

/** A control's columns that its credit reads. */
export interface CreditInput {
  readonly status: ControlStatus;
  readonly evidenceStatus: ControlEvidenceStatus;
  readonly blockingSignals: number;
}

/** The credit of 7.1 before the blocking cap; null for a not-applicable control. */
export function statusCredit(control: Omit<CreditInput, "blockingSignals">) {
  switch (control.status) {
    case "not_applicable":
      return null;
    case "inherited":
      return 1;
    case "implemented":
      return control.evidenceStatus === "current" || control.evidenceStatus === "due_soon"
        ? 1
        : 0.5;
    case "in_progress":
      return 0.5;
    case "not_started":
      return 0;
  }
}

/**
 * A control's credit `s_c` (7.1); null when it is not applicable and leaves every sum. A blocking
 * signal caps it at 0.5. An accepted signal never blocks, so an acceptance removes the cap, but it
 * never raises a control above its status credit.
 */
export function controlCredit(control: CreditInput) {
  const credit = statusCredit(control);

  if (credit === null) return null;

  return control.blockingSignals > 0 ? Math.min(credit, 0.5) : credit;
}

/** One link of a requirement, with the credit of its control (null: not applicable). */
export interface LinkInput {
  readonly relationship: Relationship;
  readonly strength: number;
  /** The SCF weight of the control, 1 to 10. */
  readonly weight: number;
  readonly credit: number | null;
}

export interface RequirementScore {
  /** `S_r`, 0 to 1; null when every link points to a not-applicable control. */
  readonly score: number | null;
  readonly met: boolean;
  /** `w_r`: the highest weight of its applicable links; 0 when none. */
  readonly weight: number;
}

/** The share a requirement must reach to be met. */
export const MET_THRESHOLD = 0.95;

/** Floating point slack, so that a share of exactly 0.95 is met. */
const EPSILON = 1e-9;

/**
 * `S_r = Σ k · s_c / Σ k` over the links to applicable controls, with `k = strength × weight`
 * (7.2). It is met at 0.95 or more when every Equal or Subset Of link to an applicable control
 * has credit 1.
 */
export function requirementScore(links: readonly LinkInput[]): RequirementScore {
  let total = 0;
  let earned = 0;
  let weight = 0;
  let anchorsMet = true;

  for (const link of links) {
    if (link.credit === null) continue;

    const k = link.strength * link.weight;

    total += k;
    earned += k * link.credit;
    weight = Math.max(weight, link.weight);

    if (link.relationship !== "intersects_with" && link.credit < 1) anchorsMet = false;
  }

  if (total === 0) return { score: null, met: false, weight: 0 };

  const score = earned / total;

  return { score, met: score + EPSILON >= MET_THRESHOLD && anchorsMet, weight };
}

/** One requirement of a framework, with its links. */
export interface RequirementInput {
  /** `requirement.scored`: it counts in the score (6.6, 7.3). */
  readonly scored: boolean;
  /** `requirement.mapped`: it has at least one link in the catalog. */
  readonly mapped: boolean;
  readonly links: readonly LinkInput[];
}

export interface FrameworkScore {
  /** 0 to 100, at most 99 while a scored requirement is not met; null with no scored set. */
  readonly percent: number | null;
  /** `F`, 0 to 1; null with no scored set. */
  readonly fraction: number | null;
  /** Scored requirements that are met. */
  readonly met: number;
  /** Requirements in the scored set: scored, mapped, and applicable. */
  readonly scored: number;
}

/**
 * `F = Σ w_r · S_r / Σ w_r` over the scored set (7.3). The card shows `percent` and "met of
 * scored"; with an empty scored set it shows "No applicable requirements", never 0% or 100%.
 */
export function frameworkScore(requirements: readonly RequirementInput[]): FrameworkScore {
  let total = 0;
  let earned = 0;
  let met = 0;
  let scored = 0;

  for (const requirement of requirements) {
    if (!requirement.scored || !requirement.mapped) continue;

    const result = requirementScore(requirement.links);

    if (result.score === null) continue;

    scored += 1;
    total += result.weight;
    earned += result.weight * result.score;

    if (result.met) met += 1;
  }

  if (scored === 0 || total === 0) return { percent: null, fraction: null, met, scored };

  const fraction = earned / total;
  const rounded = Math.round(100 * fraction);

  return { percent: met < scored ? Math.min(rounded, 99) : rounded, fraction, met, scored };
}

/** Synced rows of one framework, as the browser and the API read them. */
export interface FrameworkRows {
  readonly requirements: readonly {
    readonly id: string;
    readonly scored: boolean;
    readonly mapped: boolean;
  }[];
  readonly links: readonly {
    readonly requirementId: string;
    readonly controlId: string;
    readonly relationship: Relationship;
    readonly strength: number;
  }[];
  readonly controls: readonly (CreditInput & { readonly id: string; readonly weight: number })[];
}

/** `frameworkScore` over the rows of `requirement`, `requirement_control` and `control`. */
export function scoreFramework(rows: FrameworkRows): FrameworkScore {
  const controls = new Map(rows.controls.map((control) => [control.id, control]));
  const links = new Map<string, LinkInput[]>();

  for (const link of rows.links) {
    const control = controls.get(link.controlId);

    if (!control) continue;

    const list = links.get(link.requirementId) ?? [];

    list.push({
      relationship: link.relationship,
      strength: link.strength,
      weight: control.weight,
      credit: controlCredit(control),
    });

    links.set(link.requirementId, list);
  }

  return frameworkScore(
    rows.requirements.map((requirement) => ({
      scored: requirement.scored,
      mapped: requirement.mapped,
      links: links.get(requirement.id) ?? [],
    })),
  );
}
