import {
  CONTROL_CADENCES,
  type ControlCadence,
  CUSTOM_DOMAIN,
  EVIDENCE_FREQUENCIES,
  type EvidenceFrequency,
  isCustomControlCode,
  isOneOf,
  RELATIONSHIPS,
  type Relationship,
} from "@comp/core/compliance";
import { invalid, optionalText, requiredText } from "../compliance/context.ts";

/**
 * The pure rules of structure edits (ADR 0067): what a framework, requirement, link, control and
 * evidence item may hold. Each refuses bad input with an `Invalid` refusal, which rolls the write
 * back; the Postgres adapters check what needs rows (codes held, domains, catalog ids).
 */

/** A requirement's code: trimmed, 1 to 64 characters. */
export const requirementCode = (code: string) => requiredText(code, "A requirement's code", 64);

/** A framework's name: trimmed, 1 to 120 characters. */
export const frameworkName = (name: string) => requiredText(name, "The framework's name", 120);

/** What a requirement holds besides its code; undefined leaves a field as it is. */
export function requirementFields(input: {
  readonly name?: string | null | undefined;
  readonly text?: string | null | undefined;
  readonly parent_code?: string | null | undefined;
}) {
  return {
    name: optionalText(input.name, "A requirement's name", 300),
    text: optionalText(input.text, "A requirement's text", 10_000),
    parentCode: optionalText(input.parent_code, "A requirement's parent code", 64),
  };
}

/** A link's relationship, when given. */
export function relationshipOf(value: string | undefined): Relationship | undefined {
  if (value === undefined) return undefined;

  if (!isOneOf(RELATIONSHIPS, value)) {
    throw invalid(`A link's relationship is one of ${RELATIONSHIPS.join(", ")}.`);
  }

  return value;
}

/** A whole number from 1 to 10, when given: a link's strength or a control's weight. */
export function oneToTen(value: number | undefined, field: string) {
  if (value === undefined) return undefined;

  if (!Number.isInteger(value) || value < 1 || value > 10) {
    throw invalid(`${field} is a whole number from 1 to 10.`);
  }

  return value;
}

/** A control's cadence: one of `CONTROL_CADENCES`, or null for none; undefined when not sent. */
export function cadenceOf(value: string | null | undefined): ControlCadence | null | undefined {
  if (value === undefined || value === null) return value;

  if (!isOneOf(CONTROL_CADENCES, value)) {
    throw invalid(`A control's cadence is one of ${CONTROL_CADENCES.join(", ")}, or none.`);
  }

  return value;
}

/** An evidence item's frequency, when given. */
export function frequencyOf(value: string | undefined): EvidenceFrequency | undefined {
  if (value === undefined) return undefined;

  if (!isOneOf(EVIDENCE_FREQUENCIES, value)) {
    throw invalid(`An evidence item's frequency is one of ${EVIDENCE_FREQUENCIES.join(", ")}.`);
  }

  return value;
}

/**
 * A custom control's code, upper-cased: 2 to 32 capitals, digits, `.`, `_` or `-`, never with
 * the shape of an SCF id. The adapter also checks that no release has it and the workspace does
 * not hold it.
 */
export function customControlCode(code: string) {
  const normalized = code.trim().toUpperCase();

  if (!isCustomControlCode(normalized)) {
    throw invalid(
      "A custom control's code is 2 to 32 capitals, digits, '.', '_' or '-', and never has the shape of an SCF id such as IAC-02.",
    );
  }

  return normalized;
}

/** A control's domain as the caller names it: an SCF domain code, or `CUSTOM` when none. */
export function domainCode(value: string | undefined) {
  const code = (value ?? "").trim().toUpperCase();

  if (code === "") return CUSTOM_DOMAIN;

  if (!/^[A-Z]{2,8}$/.test(code)) throw invalid("A domain is an SCF domain code such as IAC.");

  return code;
}

/** The codes a batch of new requirements takes; refuses one taken twice or already live. */
export function newRequirementCodes(codes: readonly string[], live: ReadonlySet<string>) {
  const seen = new Set<string>();

  for (const code of codes) {
    if (seen.has(code)) throw invalid(`The code ${code} is given twice.`);

    if (live.has(code)) throw invalid(`This framework has a requirement with the code ${code}.`);

    seen.add(code);
  }

  return seen;
}

/**
 * A requirement's parent code: null, or the code of another live requirement of its framework
 * (`codes` holds them, with a batch's new codes).
 */
export function parentCodeIn(parentCode: string | null, code: string, codes: ReadonlySet<string>) {
  if (parentCode === null) return null;

  if (parentCode === code) throw invalid("A requirement cannot hang under itself.");

  if (!codes.has(parentCode)) {
    throw invalid(`This framework has no live requirement with the code ${parentCode}.`);
  }

  return parentCode;
}
