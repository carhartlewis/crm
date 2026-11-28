import type { EachConfig } from "./definition.ts";
import type { JsonValue } from "./json.ts";

/**
 * `each` steps (spec 4.4): split an array input into batches before any work starts, and combine
 * the items' results into the step's output.
 */

/** The most bytes of item results a step's output keeps; above it, only the counts. */
export const MAX_EACH_RESULTS_BYTES = 256 * 1024;

/** A preview runs only this many items (batches). */
export const PREVIEW_ITEM_LIMIT = 3;

export type ItemPlan =
  | {
      readonly ok: true;
      /** The batches to run, in index order. A preview gets only the first few. */
      readonly batches: readonly (readonly JsonValue[])[];
      /** The items in the whole list. */
      readonly itemCount: number;
      /** The batches the real run takes. */
      readonly batchCount: number;
    }
  | { readonly ok: false; readonly error: string };

/** The sentence a step fails with when its list is too long. */
export function tooManyItemsMessage(count: number, max: number): string {
  return `${count} items is more than this step allows (${max})`;
}

/**
 * Splits the list named by `each.from` into batches of `each.batch`. A value that is not a list, or
 * a list longer than `each.maxItems`, fails the step before any work starts.
 */
export function planItems(
  list: JsonValue | undefined,
  each: Pick<EachConfig, "from" | "batch" | "maxItems">,
  preview = false,
): ItemPlan {
  if (!Array.isArray(list))
    return {
      ok: false,
      error: `The input "${each.from}" is not a list, so the step cannot run once per item.`,
    };

  if (list.length > each.maxItems)
    return { ok: false, error: tooManyItemsMessage(list.length, each.maxItems) };

  const batches: JsonValue[][] = [];

  for (let start = 0; start < list.length; start += each.batch)
    batches.push(list.slice(start, start + each.batch));

  return {
    ok: true,
    batches: preview ? batches.slice(0, PREVIEW_ITEM_LIMIT) : batches,
    itemCount: list.length,
    batchCount: batches.length,
  };
}

export type ItemStatus = "succeeded" | "failed" | "canceled";

/** One settled item. */
export interface ItemResult {
  readonly index: number;
  readonly status: ItemStatus;
  readonly output: JsonValue;
}

/** An `each` step's output. `results` is left out when it would be over 256 KB. */
export interface EachOutput {
  readonly results?: readonly JsonValue[];
  readonly succeeded: number;
  readonly failed: number;
  readonly total: number;
}

export interface ItemAggregate {
  readonly output: EachOutput;
  /** True when the step fails. */
  readonly failed: boolean;
}

/**
 * The step's output from its items: each item's output in index order (null for an item that did
 * not succeed), with the counts. `failed` says whether the step fails: with `all` (the default)
 * only when every item failed, with `any` on the first failed item. A canceled item counts as
 * neither. A step with no items succeeds.
 */
export function aggregateItems(
  results: readonly ItemResult[],
  failWhen: EachConfig["failWhen"],
): ItemAggregate {
  const ordered = results.toSorted((a, b) => a.index - b.index);
  const succeeded = ordered.filter((item) => item.status === "succeeded").length;
  const failed = ordered.filter((item) => item.status === "failed").length;
  const total = ordered.length;
  const outputs = ordered.map((item) => (item.status === "succeeded" ? item.output : null));

  const fits =
    new TextEncoder().encode(JSON.stringify(outputs)).byteLength <= MAX_EACH_RESULTS_BYTES;

  const counts = { succeeded, failed, total };

  return {
    output: fits ? { results: outputs, ...counts } : counts,
    failed: failWhen === "any" ? failed > 0 : failed > 0 && succeeded === 0,
  };
}
