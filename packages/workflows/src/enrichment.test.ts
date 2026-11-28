import { describe, expect, test } from "bun:test";
import { enrichmentStatusOf, enrichmentStatusWithoutRun, mirrorsEnrichment } from "./enrichment.ts";

const run = (status: Parameters<typeof enrichmentStatusOf>[0]["status"], patch = {}) => ({
  status,
  skippedReason: null,
  error: null,
  ...patch,
});

describe("enrichmentStatusOf", () => {
  test("mirrors each run status as the spec's table says", () => {
    expect(enrichmentStatusOf(run("queued")).status).toBe("pending");
    expect(enrichmentStatusOf(run("running")).status).toBe("running");
    expect(enrichmentStatusOf(run("waiting")).status).toBe("running");
    expect(enrichmentStatusOf(run("succeeded")).status).toBe("complete");
    expect(enrichmentStatusOf(run("canceled")).status).toBe("skipped");
  });

  test("a run that skipped gives skipped", () => {
    expect(enrichmentStatusOf(run("succeeded", { skippedReason: "Archived." })).status).toBe(
      "skipped",
    );
  });

  test("a failed run carries its error", () => {
    expect(enrichmentStatusOf(run("failed", { error: "The agent did not finish" }))).toEqual({
      status: "failed",
      error: "The agent did not finish",
    });
    expect(enrichmentStatusOf(run("failed")).error).toBe("The research workflow failed.");
  });
});

describe("enrichmentStatusWithoutRun", () => {
  const active = { status: "active", suspendedReason: null, activeVersionId: "wfv_1" } as const;

  test("an active workflow leaves the status to the run", () => {
    expect(enrichmentStatusWithoutRun(active)).toBeNull();
  });

  test("paused, archived, suspended or missing workflows give skipped", () => {
    expect(enrichmentStatusWithoutRun({ ...active, status: "paused" })).toBe("skipped");
    expect(enrichmentStatusWithoutRun({ ...active, status: "archived" })).toBe("skipped");
    expect(enrichmentStatusWithoutRun({ ...active, suspendedReason: "repeated_failures" })).toBe(
      "skipped",
    );
    expect(enrichmentStatusWithoutRun({ ...active, activeVersionId: null })).toBe("skipped");
    expect(enrichmentStatusWithoutRun(null)).toBe("skipped");
  });
});

test("only research presets mirror", () => {
  expect(mirrorsEnrichment({ presetKey: "research-company" })).toBe(true);
  expect(mirrorsEnrichment({ presetKey: "fill-field" })).toBe(false);
  expect(mirrorsEnrichment({ presetKey: null })).toBe(false);
});
