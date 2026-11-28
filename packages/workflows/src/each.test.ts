import { describe, expect, test } from "bun:test";
import { aggregateItems, MAX_EACH_RESULTS_BYTES, planItems } from "./each.ts";

const each = { from: "record_ids", batch: 10, maxItems: 25 };

describe("planItems", () => {
  test("splits the list into batches in order", () => {
    const list = Array.from({ length: 23 }, (_, index) => `com_${index}`);
    const plan = planItems(list, each);

    expect(plan.ok).toBe(true);

    if (!plan.ok) return;

    expect(plan.batches.map((batch) => batch.length)).toEqual([10, 10, 3]);
    expect(plan.batches[2]).toEqual(["com_20", "com_21", "com_22"]);
    expect(plan.itemCount).toBe(23);
    expect(plan.batchCount).toBe(3);
  });

  test("an empty list has no batches", () => {
    expect(planItems([], each)).toEqual({ ok: true, batches: [], itemCount: 0, batchCount: 0 });
  });

  test("fails above maxItems with the spec's sentence", () => {
    const list = Array.from({ length: 26 }, (_, index) => index);

    expect(planItems(list, each)).toEqual({
      ok: false,
      error: "26 items is more than this step allows (25)",
    });
  });

  test("fails when the input is not a list", () => {
    const plan = planItems({ ids: [] }, each);

    expect(plan.ok).toBe(false);
  });

  test("a preview runs the first 3 batches and says how many the run would take", () => {
    const list = Array.from({ length: 25 }, (_, index) => index);
    const plan = planItems(list, { ...each, batch: 5 }, true);

    expect(plan.ok && plan.batches.length).toBe(3);
    expect(plan.ok && plan.batchCount).toBe(5);
  });
});

describe("aggregateItems", () => {
  test("keeps each output in index order with the counts", () => {
    const result = aggregateItems(
      [
        { index: 1, status: "failed", output: null },
        { index: 0, status: "succeeded", output: { filled: 7 } },
        { index: 2, status: "succeeded", output: { filled: 3 } },
      ],
      "all",
    );

    expect(result).toEqual({
      output: { results: [{ filled: 7 }, null, { filled: 3 }], succeeded: 2, failed: 1, total: 3 },
      failed: false,
    });
  });

  test("all fails only when every item failed; any fails on one", () => {
    const oneFailed = [
      { index: 0, status: "succeeded", output: 1 },
      { index: 1, status: "failed", output: null },
    ] as const;

    const allFailed = [
      { index: 0, status: "failed", output: null },
      { index: 1, status: "failed", output: null },
    ] as const;

    expect(aggregateItems(oneFailed, "all").failed).toBe(false);
    expect(aggregateItems(oneFailed, "any").failed).toBe(true);
    expect(aggregateItems(allFailed, "all").failed).toBe(true);
    expect(aggregateItems([], "all").failed).toBe(false);
  });

  test("keeps only the counts when the results are over 256 KB", () => {
    const big = "x".repeat(MAX_EACH_RESULTS_BYTES / 2);

    const result = aggregateItems(
      [
        { index: 0, status: "succeeded", output: big },
        { index: 1, status: "succeeded", output: big },
      ],
      "all",
    );

    expect(result.output).toEqual({ succeeded: 2, failed: 0, total: 2 });
  });
});
