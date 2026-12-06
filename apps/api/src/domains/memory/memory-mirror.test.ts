import type { MemoryFactRow, MemorySourceRow } from "@comp/core/memory";
import { describe, expect, test } from "bun:test";
import { factsJson, PENDING_GRACE_MS, planReplace, sourcesJson } from "./memory-mirror.ts";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const AT = "2026-11-01T10:00:00.123Z";
const owner = { workspaceId: "ws", companyId: "com_1", contactId: null, dealId: null };

const source = (id: string, extra: Partial<MemorySourceRow> = {}): MemorySourceRow => ({
  id,
  kind: "website_research",
  title: id,
  summary: null,
  status: "done",
  createdAt: AT,
  updatedAt: AT,
  ...extra,
});

const fact = (id: string, extra: Partial<MemoryFactRow> = {}): MemoryFactRow => ({
  id,
  sourceId: "s1",
  text: id,
  isStatic: false,
  isLatest: true,
  isForgotten: false,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  ...extra,
});

/** A row as the copy holds it. */
const savedSource = (row: MemorySourceRow) => ({
  id: row.id,
  kind: row.kind ?? "source",
  title: row.title,
  summary: row.summary,
  status: row.status,
  createdAt: new Date(row.createdAt),
  updatedAt: new Date(row.updatedAt),
});

const savedFact = (row: MemoryFactRow) => ({
  ...row,
  createdAt: new Date(row.createdAt),
  updatedAt: new Date(row.updatedAt),
});

describe("planReplace", () => {
  test("writes new and changed rows only", () => {
    const saved = {
      sources: [savedSource(source("s1")), savedSource(source("s2"))],
      facts: [savedFact(fact("f1")), savedFact(fact("f2"))],
    };

    const plan = planReplace(
      saved,
      {
        sources: [source("s1"), source("s2", { status: "processing" }), source("s3")],
        facts: [fact("f1"), fact("f2", { isForgotten: true }), fact("f3")],
      },
      NOW,
    );

    expect(plan.sources.map((row) => row.id)).toEqual(["s2", "s3"]);
    expect(plan.facts.map((row) => row.id)).toEqual(["f2", "f3"]);
    expect(plan.goneSources).toEqual([]);
    expect(plan.goneFacts).toEqual([]);
  });

  test("sees a change in any written column", () => {
    const saved = { sources: [], facts: [savedFact(fact("f1"))] };

    const changes: Partial<MemoryFactRow>[] = [
      { sourceId: null },
      { text: "other" },
      { isStatic: true },
      { isLatest: false },
      { isForgotten: true },
      { version: 2 },
      { createdAt: "2026-11-02T00:00:00.000Z" },
      { updatedAt: "2026-11-02T00:00:00.000Z" },
    ];

    expect(planReplace(saved, { sources: [], facts: [fact("f1")] }, NOW).facts).toEqual([]);

    for (const change of changes) {
      const plan = planReplace(saved, { sources: [], facts: [fact("f1", change)] }, NOW);

      expect(plan.facts.map((row) => row.id)).toEqual(["f1"]);
    }
  });

  test("drops missing rows but keeps a young pending note", () => {
    const note = {
      ...savedSource(source("note", { kind: "member_note", status: "processing" })),
      createdAt: new Date(NOW.getTime() - PENDING_GRACE_MS + 1_000),
    };

    const stale = {
      ...note,
      id: "old-note",
      createdAt: new Date(NOW.getTime() - PENDING_GRACE_MS),
    };

    const plan = planReplace(
      {
        sources: [savedSource(source("s1")), note, stale],
        facts: [savedFact(fact("f1")), savedFact(fact("f2"))],
      },
      { sources: [], facts: [fact("f2")] },
      NOW,
    );

    expect(plan.goneSources).toEqual(["s1", "old-note"]);
    expect(plan.goneFacts).toEqual(["f1"]);
    expect(plan.pending).toBe(1);
  });

  test("writes each id once, the last listed", () => {
    const plan = planReplace(
      { sources: [], facts: [] },
      {
        sources: [source("s1", { title: "first" }), source("s1", { title: "last" })],
        facts: [fact("f1", { text: "first" }), fact("f2"), fact("f1", { text: "last" })],
      },
      NOW,
    );

    expect(plan.sources.map((row) => row.title)).toEqual(["last"]);
    expect(plan.facts.map((row) => [row.id, row.text])).toEqual([
      ["f1", "last"],
      ["f2", "f2"],
    ]);
  });

  test("gives a source with no kind the plain kind", () => {
    const plan = planReplace(
      { sources: [], facts: [] },
      { sources: [source("s1", { kind: null })], facts: [] },
      NOW,
    );

    expect(plan.sources[0]?.kind).toBe("source");
  });
});

describe("the upsert payload", () => {
  test("carries the owner, nulls and exact times for json_to_recordset", () => {
    const plan = planReplace(
      { sources: [], facts: [] },
      {
        sources: [source("s1", { title: `"quoted" \\ é 😀` })],
        facts: [fact("f1", { sourceId: null, text: "NULL\n", isStatic: true, version: 3 })],
      },
      NOW,
    );

    expect(JSON.parse(sourcesJson(owner, plan.sources))).toEqual([
      {
        id: "s1",
        workspace_id: "ws",
        company_id: "com_1",
        contact_id: null,
        deal_id: null,
        kind: "website_research",
        title: `"quoted" \\ é 😀`,
        summary: null,
        status: "done",
        created_at: AT,
        updated_at: AT,
      },
    ]);

    expect(JSON.parse(factsJson(owner, plan.facts))).toEqual([
      {
        id: "f1",
        workspace_id: "ws",
        company_id: "com_1",
        contact_id: null,
        deal_id: null,
        source_id: null,
        text: "NULL\n",
        is_static: true,
        is_latest: true,
        is_forgotten: false,
        version: 3,
        created_at: AT,
        updated_at: AT,
      },
    ]);
  });
});
