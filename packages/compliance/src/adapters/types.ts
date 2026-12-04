import type { Severity, SignalOutcome, SourceKind } from "@comp/core/compliance";
import type { EventType, HubEvent } from "@comp/core/events";
import type { TaskRuleInfo } from "../tasks.ts";

/**
 * The signal adapter contract (spec 8.10): the one module part the hub calls. An adapter names
 * its events, how its sources reach SCF controls, and turns a source's current state into signal
 * drafts. Everything here is pure; the API reads a source's rows into its `SourceState` with a
 * `SourceReaders` implementation and runs the writers.
 */

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonObject = { readonly [key: string]: JsonValue };

/** An SCF control id, such as `IAC-02`. Signals name SCF controls, not workspace rows. */
export type ScfControlId = string;

export interface SignalProof {
  /** At most 300 characters (`PROOF_SUMMARY_MAX`). */
  readonly summary: string;
  /** Ids, counts and codes; never synced. */
  readonly details: JsonObject;
  /** Null: the writer uses the collection time plus the control cadence (7.0). */
  readonly validUntil: Date | null;
  /**
   * When the source showed what the proof says, such as a scan's verification; the cadence
   * counts from it. Absent or null: the moment the proof is written.
   */
  readonly collectedAt?: Date | null;
}

export interface SignalDraft {
  /** Rule and source adapters name the control; Jev adapters get theirs from source links. */
  readonly scfControlId?: ScfControlId;
  readonly outcome: SignalOutcome;
  readonly severity: Severity | null;
  readonly fixBy: Date | null;
  readonly riskAcceptanceId: string | null;
  /** The ERL items this signal proves (8.4). Empty: the link's evidence code, else the ATT item. */
  readonly evidenceCodes?: readonly string[];
  readonly proof: SignalProof | null;
  /** Changes when the source's proof changes, so a new proof replaces the old one. */
  readonly sourceVersion: string;
}

/** The kinds an adapter can have: one per signal source kind. */
export type AdapterKind = SourceKind;

/** How a source reaches SCF controls. */
export type AdapterLinks<S = unknown> =
  /** A fixed control list. */
  | { readonly by: "rule"; readonly controls: readonly ScfControlId[] }
  /** Rows of `source_control_link` that Jev writes (spec 9.1.6). */
  | {
      readonly by: "jev";
      /** The events that add a source that needs links, such as `vendor_finding.found`. */
      readonly linkOn: readonly EventType[];
      /** The control linked when Jev links nothing or fails; null asks a member for a link. */
      readonly fallback: ScfControlId | null;
      /** The ERL item of the fallback that a fix proves. */
      readonly fallbackEvidenceCode: string | null;
      /** What Jev reads about the source to pick controls: data, never instructions. */
      readonly linkText: (state: S) => string;
      /**
       * Jev answers once per key, cached without a workspace (spec 8.6): the check key
       * `<provider>:<check id>` of a finding, a hash of a requirement's text.
       */
      readonly linkKey: (state: S) => string;
    }
  /** The source row names its controls, as `policy_control` does. */
  | { readonly by: "source" };

/**
 * Sources an event changes that its own ids do not name, read by the API from current rows. Each
 * is a fixed lookup, so the adapter stays pure.
 */
export type SourceLookup =
  /** The vendor of the subject `vendor_document`. */
  | "document_vendor"
  /** The requirements read from the subject `vendor_document`. */
  | "document_requirements"
  /** Every finding of the subject `vendor_scan`'s connection. */
  | "scan_findings"
  /** The findings whose risk is the event payload's `riskId`. */
  | "risk_findings"
  /** The pentest findings whose risk is the event payload's `riskId`. */
  | "risk_pentest_findings"
  /** The pentest findings the subject `pentest_run` saw: a run may rate a known one anew. */
  | "run_pentest_findings";

/** A time column the clock reads through a partial index (8.9). */
export interface ClockColumn {
  readonly table: string;
  readonly column: string;
  readonly event: EventType;
  /** Days relative to the column's time at which the event fires: `-14` is 14 days before. */
  readonly offsetsDays: readonly number[];
}

export interface SignalAdapter<K extends AdapterKind, S> {
  readonly kind: K;
  readonly events: readonly EventType[];
  /** The sources an event changes. A person event changes one source per check kind. */
  readonly sourcesOf: (event: HubEvent) => readonly string[];
  /** The events whose sources come from current rows, and the lookup that finds them. */
  readonly related?: Partial<Readonly<Record<EventType, SourceLookup>>>;
  readonly links: AdapterLinks<S>;
  /** The current source state to signal drafts. */
  readonly signals: (state: S, now: Date) => readonly SignalDraft[];
  /** The module's task rules (8.4.1). The tasks listener adds their events to its own. */
  readonly tasks?: readonly TaskRuleInfo[];
  /** The module's time columns (8.9). */
  readonly clock?: readonly ClockColumn[];
}

/** A short, stable hash for `source_version` values. Client-safe (cyrb53). */
export function versionHash(parts: readonly string[]) {
  const text = parts.join("\n");
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);

    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** A summary cut to the 300 characters a proof holds. */
export function summary(text: string) {
  return text.length <= 300 ? text : `${text.slice(0, 299)}…`;
}

/** A failed draft that never blocks: medium, with no fix-by date. */
export function mediumFail(scfControlId: ScfControlId, sourceVersion: string): SignalDraft {
  return {
    scfControlId,
    outcome: "fail",
    severity: "medium",
    fixBy: null,
    riskAcceptanceId: null,
    proof: null,
    sourceVersion,
  };
}

export function voidDraft(scfControlId: ScfControlId, sourceVersion = "void"): SignalDraft {
  return {
    scfControlId,
    outcome: "void",
    severity: null,
    fixBy: null,
    riskAcceptanceId: null,
    proof: null,
    sourceVersion,
  };
}

export const iso = (date: Date | null) => (date ? date.toISOString() : "none");
