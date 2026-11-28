import { describe, expect, test } from "bun:test";
import {
  emptyFieldNote,
  endedBatches,
  fillBatches,
  fillCounts,
  fillQuestion,
  fillReadVersion,
  fillRunQuery,
  fillWords,
  offersRefill,
  showsInHeader,
  tooManyWords,
} from "./field-fill.ts";

const ids = (count: number) => Array.from({ length: count }, (_, index) => `com_${index}`);

describe("fillCounts", () => {
  test("counts records by batch, and answers only from batches that succeeded", () => {
    const counts = fillCounts([
      { status: "succeeded", items: ids(10), output: { filled: 8, unanswered: 2 } },
      { status: "failed", items: ids(10), output: null },
      { status: "running", items: ids(10), output: null },
      { status: "pending", items: ids(4), output: null },
    ]);

    expect(counts).toEqual({ total: 34, done: 20, filled: 8, notFound: 2, failed: 10 });
  });

  test("an answer it cannot read counts as nothing", () => {
    expect(fillCounts([{ status: "succeeded", items: "x", output: "y" }])).toEqual({
      total: 0,
      done: 0,
      filled: 0,
      notFound: 0,
      failed: 0,
    });
  });
});

describe("fillWords", () => {
  const counts = { total: 480, done: 120, filled: 100, notFound: 20, failed: 0 };

  test("a live fill counts records", () => {
    expect(fillWords({ status: "running", skipped_reason: null }, counts).text).toBe(
      "Filling 120 of 480",
    );
    expect(fillWords({ status: "running", skipped_reason: null }, null).text).toBe("Filling");
    expect(fillWords({ status: "queued", skipped_reason: null }, null).live).toBe(true);
  });

  test("a finished fill says what it filled and what it did not find", () => {
    const done = fillWords(
      { status: "succeeded", skipped_reason: null },
      { total: 480, done: 480, filled: 410, notFound: 70, failed: 0 },
    );

    expect(done).toEqual({ text: "Filled 410 · 70 not found", live: false, notFound: true });
    expect(
      fillWords(
        { status: "succeeded", skipped_reason: null },
        { ...counts, notFound: 0, failed: 10 },
      ).text,
    ).toBe("Filled 100 · 10 failed");
  });

  test("a skipped, stopped or failed fill says so", () => {
    expect(fillWords({ status: "succeeded", skipped_reason: "no brief" }, null).text).toBe(
      "Nothing to fill",
    );
    expect(fillWords({ status: "canceled", skipped_reason: null }, counts).text).toBe(
      "Stopped · 100 filled",
    );
    expect(fillWords({ status: "failed", skipped_reason: null }, null).text).toBe("Fill failed");
  });
});

describe("the run read", () => {
  test("fetches again each time a batch ends", () => {
    const items = [
      { run_id: "wfr_1", status: "succeeded" },
      { run_id: "wfr_1", status: "running" },
      { run_id: "wfr_2", status: "failed" },
    ];

    expect(endedBatches(items, "wfr_1")).toBe(1);

    const run = { id: "wfr_1", workflow_id: "wfk_1" };

    expect(fillRunQuery("u1", "ws1", run, 1).queryKey).not.toEqual(
      fillRunQuery("u1", "ws1", run, 2).queryKey,
    );
  });

  test("reads the run again when the plan lists batches, before any batch ends", () => {
    const listed = [
      { run_id: "wfr_1", status: "queued" },
      { run_id: "wfr_1", status: "queued" },
    ];

    expect(fillReadVersion([], "wfr_1")).toBe("0:0");
    expect(fillReadVersion(listed, "wfr_1")).toBe("2:0");
    expect(fillReadVersion([...listed, { run_id: "wfr_2", status: "succeeded" }], "wfr_1")).toBe(
      "2:0",
    );
    expect(fillReadVersion([{ run_id: "wfr_1", status: "succeeded" }, listed[0]!], "wfr_1")).toBe(
      "2:1",
    );
  });

  test("reads the batches of the fill step only", () => {
    const batch = {
      index: 0,
      status: "succeeded",
      items: [],
      output: null,
      error: null,
      startedAt: null,
      finishedAt: null,
    };

    const step = (key: string, items: (typeof batch)[]) => ({
      key,
      name: key,
      status: "succeeded",
      output: null,
      error: null,
      wouldDo: null,
      log: null,
      resumeState: null,
      resumeAt: null,
      attempt: 1,
      sessionId: null,
      startedAt: null,
      finishedAt: null,
      items,
    });

    expect(fillBatches({ steps: [step("plan", []), step("fill", [batch])] })).toEqual([batch]);
    expect(fillBatches(undefined)).toEqual([]);
  });
});

describe("Fill again with the new brief", () => {
  const field = {
    agent_filled: true,
    agent_brief: "The latest round",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
  };

  test("shows after the field changed since its last fill", () => {
    expect(offersRefill(field, 10, { created_at: "2026-11-10T00:00:00Z" })).toBe(true);
    expect(offersRefill(field, 10, { created_at: "2026-11-25T00:00:00Z" })).toBe(false);
    expect(offersRefill(field, 10, null)).toBe(true);
  });

  test("never for a field with no values, no brief, or that members fill", () => {
    expect(offersRefill(field, 0, null)).toBe(false);
    expect(offersRefill({ ...field, agent_brief: null }, 10, null)).toBe(false);
    expect(offersRefill({ ...field, agent_filled: false }, 10, null)).toBe(false);
  });
});

test("the copy matches the spec", () => {
  const companies = { one: "company", many: "companies" };

  expect(fillQuestion({ count: 480, label: "Funding stage" }, companies)).toBe(
    "Fill Funding stage on 480 companies?",
  );
  expect(emptyFieldNote(companies, 480)).toBe(
    "New companies get this filled by research. Fill the rest for the 480 that existed before.",
  );
  expect(tooManyWords({ count: 2400, max: 2000, label: "Funding stage" }, companies)).toContain(
    "more than one fill takes (2000)",
  );
});

test("the header shows a fill while it runs and for a day after", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const run = { created_at: "2026-11-20T00:00:00Z", finished_at: "2026-11-28T00:00:00Z" };

  expect(showsInHeader(run, { live: false }, now)).toBe(true);
  expect(showsInHeader({ ...run, finished_at: "2026-11-26T00:00:00Z" }, { live: false }, now)).toBe(
    false,
  );
  expect(showsInHeader({ ...run, finished_at: null }, { live: true }, now)).toBe(true);
});
