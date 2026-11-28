import { Schema } from "effect";

/**
 * Rules that the API and the web forms share, so a form shows the same error that the API would
 * return.
 */

/** The longest "What changed" note on a published version, in characters. */
export const WHAT_CHANGED_MAX = 280;

/** Null when the note is fine; else the sentence the publish form shows under the field. */
export function whatChangedProblem(note: string): string | null {
  return [...note.trim()].length > WHAT_CHANGED_MAX
    ? `Keep the note to ${WHAT_CHANGED_MAX} characters or fewer.`
    : null;
}

/** The note as the publish endpoint accepts it. */
export const WhatChangedNote = Schema.String.check(
  Schema.makeFilter((note: string) => whatChangedProblem(note) ?? undefined),
);
