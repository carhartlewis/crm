/** Pure rules behind record writes: field picking, stage changes and browser timestamps. */
import {
  type FieldSpec,
  isDealStage,
  isLosingStage,
  isOpenStage,
  normalizePatch,
} from "@comp/core/records";
import type { DealBase } from "@comp/core/money";
import type { RecordPatch, RecordRow } from "./records-store.ts";

/** A create body's text fields. */
export type Raw = Readonly<Record<string, string | null | undefined>>;

/** Optional fields of a create body, normalised by the kind's field specs. */
export function createFields(fields: readonly FieldSpec[], input: Raw, columns: string[]) {
  const picked: Record<string, string | null> = {};

  for (const column of columns) {
    const value = input[column];

    if (value !== undefined) picked[column] = value;
  }

  return normalizePatch(fields, picked);
}

/** A column's value as text (numerics come back as text or numbers), or `null`. */
export function textOf(value: RecordRow[string]) {
  return value === null || value === undefined ? null : String(value);
}

/** A row's company id, or `null` when it has none. */
export function companyOf(row: RecordRow | null) {
  const id = row?.["companyId"];

  return id === null || id === undefined ? null : String(id);
}

/** The columns a stage change sets; `null` for a stage that doesn't exist. */
export function stageWrite(stage: string, closedReason: string | null | undefined, at: Date) {
  if (!isDealStage(stage)) return null;

  if (isOpenStage(stage)) return { stage, stageChangedAt: at, closedAt: null, closedReason: null };

  return {
    stage,
    stageChangedAt: at,
    closedAt: at,
    closedReason: isLosingStage(stage) ? (closedReason ?? null) : null,
  };
}

/** A timestamp from the browser, or `fallback` when absent; `null` when it doesn't parse. */
export function instant(value: string | null | undefined, fallback: Date | null) {
  if (value === undefined || value === null || value === "") return fallback;

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

/** A deal's stored base amount as ORM fields (ADR 0024). */
export const baseFields = (base: DealBase): RecordPatch => ({
  baseAmount: base.baseAmount,
  baseCurrency: base.baseCurrency,
  fxRate: base.fxRate,
  fxRateAt: base.fxRateAt,
});
