import type { PersonCheckKind, PersonCheckStatus, PersonStatus } from "@comp/core/compliance";
import { isCountingCheck } from "../state.ts";
import { inCheckScope, TASK_RULES, WORKFORCE_KINDS, type WorkforceKind } from "../tasks.ts";
import {
  iso,
  mediumFail,
  type SignalAdapter,
  type SignalDraft,
  summary,
  versionHash,
  voidDraft,
} from "./types.ts";

/**
 * The `workforce` rule adapter (spec 9.5): one source per check kind (`source_id = <kind>`), so
 * one signal per workspace, kind and control. It passes when everyone in scope has a counting
 * check of the kind.
 */

/** The SCF controls (2026.3) each check kind proves, with the ERL items of each. */
export const WORKFORCE_CONTROLS: Readonly<
  Record<
    WorkforceKind,
    readonly { readonly control: string; readonly evidenceCodes: readonly string[] }[]
  >
> = {
  background_check: [{ control: "HRS-05", evidenceCodes: ["E-HRS-17"] }],
  policy_acknowledgement: [
    { control: "HRS-08.2", evidenceCodes: ["E-HRS-18"] },
    { control: "HRS-06.1", evidenceCodes: ["E-HRS-22"] },
  ],
  security_awareness: [{ control: "SAT-04", evidenceCodes: ["E-SAT-02", "E-SAT-04"] }],
  departure: [
    { control: "HRS-12", evidenceCodes: ["E-HRS-19"] },
    { control: "IAC-04.2", evidenceCodes: ["E-HRS-19"] },
  ],
};

const LABELS: Readonly<Record<WorkforceKind, string>> = {
  background_check: "background check",
  policy_acknowledgement: "policy acknowledgement",
  security_awareness: "security awareness training",
  departure: "departure check",
};

export interface WorkforceState {
  /** The source id. */
  readonly kind: WorkforceKind;
  readonly people: readonly {
    readonly id: string;
    readonly status: PersonStatus;
    readonly leftAt: Date | null;
  }[];
  /** Checks of this kind. */
  readonly checks: readonly {
    readonly id: string;
    readonly personId: string;
    readonly status: PersonCheckStatus;
    readonly validUntil: Date | null;
  }[];
}

export function isWorkforceKind(kind: PersonCheckKind): kind is WorkforceKind {
  return WORKFORCE_KINDS.some((candidate) => candidate === kind);
}

/** The counting check of a person that lasts longest: one with no expiry first. */
function bestCheck(checks: WorkforceState["checks"], personId: string, now: Date) {
  return checks
    .filter((check) => check.personId === personId && isCountingCheck(check, now))
    .toSorted((a, b) => {
      if (a.validUntil === null || b.validUntil === null) {
        return a.validUntil === null ? (b.validUntil === null ? a.id.localeCompare(b.id) : -1) : 1;
      }

      return b.validUntil.getTime() - a.validUntil.getTime() || a.id.localeCompare(b.id);
    })[0];
}

export function workforceSignals(state: WorkforceState, now: Date): readonly SignalDraft[] {
  const rules = WORKFORCE_CONTROLS[state.kind];
  const label = LABELS[state.kind];

  const scope = state.people
    .filter((person) => inCheckScope(person, state.kind, now))
    .toSorted((a, b) => a.id.localeCompare(b.id));

  if (scope.length === 0) return rules.map((rule) => voidDraft(rule.control));

  const held = scope.map((person) => ({ person, check: bestCheck(state.checks, person.id, now) }));
  const missing = held.filter((entry) => !entry.check).map((entry) => entry.person.id);

  if (missing.length > 0) {
    const version = `fail:${versionHash(missing)}`;

    return rules.map((rule) => mediumFail(rule.control, version));
  }

  const checks = held.flatMap((entry) => (entry.check ? [entry.check] : []));

  const validUntil = checks
    .flatMap((check) => (check.validUntil ? [check.validUntil] : []))
    .reduce<Date | null>((min, date) => (min === null || date < min ? date : min), null);

  const sourceVersion = `pass:${versionHash(
    checks.map((check) => `${check.personId}:${check.id}:${iso(check.validUntil)}`),
  )}`;

  const people = scope.length === 1 ? "1 person has" : `${scope.length} people have`;

  return rules.map(
    (rule): SignalDraft => ({
      scfControlId: rule.control,
      outcome: "pass",
      severity: null,
      fixBy: null,
      riskAcceptanceId: null,
      evidenceCodes: rule.evidenceCodes,
      proof: {
        summary: summary(`${people} a current ${label}.`),
        details: {
          kind: state.kind,
          people: scope.length,
          personIds: scope.map((person) => person.id),
          checkIds: checks.map((check) => check.id),
        },
        validUntil,
      },
      sourceVersion,
    }),
  );
}

export const workforceAdapter: SignalAdapter<"workforce", WorkforceState> = {
  kind: "workforce",
  events: ["person.added", "person.updated", "person_check.decided", "person_check.expired"],
  sourcesOf: (event) => {
    if (event.type === "person.added" || event.type === "person.updated") return WORKFORCE_KINDS;

    if (event.type === "person_check.decided" || event.type === "person_check.expired") {
      return isWorkforceKind(event.payload.kind) ? [event.payload.kind] : [];
    }

    return [];
  },
  links: {
    by: "rule",
    controls: WORKFORCE_KINDS.flatMap((kind) =>
      WORKFORCE_CONTROLS[kind].map((rule) => rule.control),
    ),
  },
  signals: workforceSignals,
  tasks: [TASK_RULES.person_check],
  clock: [
    {
      table: "person_check",
      column: "valid_until",
      event: "person_check.expired",
      offsetsDays: [0],
    },
  ],
};
