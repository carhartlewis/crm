import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { retiredPresetByKey } from "@comp/workflows/presets";
import { derivedDraft, insertDraft, setActive, setDraft } from "./workflow-draft-columns-pg.ts";
import { draftOf, draftProblems, graphOf } from "./workflow-draft.ts";
import { definitionJson } from "./workflow-store.ts";

const SRC = join(import.meta.dir, "../..");

const OWNER = join(import.meta.dir, "workflow-draft-columns-pg.ts");

/** SQL that writes the draft or the active version without this module's fragments. */
const WRITES = [
  { what: "SET draft_definition", pattern: /\bdraft_definition\s*=(?!=)/ },
  {
    what: "INSERT … draft_definition",
    pattern: /INSERT\s+INTO\s+workflow\s*\([^)]*draft_definition/,
  },
  { what: 'a "draft_definition" column name', pattern: /["']draft_definition["']\s*,/ },
  { what: "SET active_version_id", pattern: /\bactive_version_id\s*=\s*\$/ },
  { what: 'an "active_version_id" column name', pattern: /["'`]active_version_id\s*=/ },
];

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });

  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !/\.(test|integration\.test)\.ts$/.test(entry.name),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("the synced draft columns (ADR 0042)", () => {
  test("only workflow-draft-columns-pg.ts writes the draft or the active version", async () => {
    const files = (await sources(SRC)).filter((file) => file !== OWNER);
    const texts = await Promise.all(files.map((file) => Bun.file(file).text()));

    const offenders = files.flatMap((file, index) =>
      WRITES.flatMap(({ what, pattern }) =>
        pattern.test(texts[index] ?? "") ? [`${file.slice(SRC.length + 1)}: ${what}`] : [],
      ),
    );

    // A writer that sets `draft_definition` or `active_version_id` itself leaves `draft_graph`,
    // `draft_problems`, `draft_differs` or `draft_revision` behind: use `insertDraft`,
    // `setDraft` or `setActive` instead.
    expect(offenders).toEqual([]);
  });

  test("the scan finds a writer that forgets", () => {
    const forgetful = [
      "UPDATE workflow SET draft_definition = $2::jsonb WHERE id = $1",
      "INSERT INTO workflow (id, workspace_id, draft_definition) VALUES ($1, $2, $3)",
      'add("draft_definition", value)',
      "UPDATE workflow SET active_version_id = $2 WHERE id = $1",
    ];

    for (const sql of forgetful) expect(WRITES.some(({ pattern }) => pattern.test(sql))).toBe(true);

    // Reads and comparisons are not writes.
    for (const sql of [
      "SELECT id, draft_definition FROM workflow",
      "w.draft_definition IS NOT DISTINCT FROM (SELECT v.definition FROM workflow_version v WHERE v.id = w.active_version_id)",
      "readonly draft_definition: JsonValue | null;",
    ])
      expect(WRITES.some(({ pattern }) => pattern.test(sql))).toBe(false);
  });

  const preset = retiredPresetByKey("fill-field");

  if (!preset) throw new Error("The fill-field preset is missing.");

  const draft = definitionJson(preset.definition);
  const someCode = preset.definition.nodes.find((node) => node.code)?.code ?? "";

  test("derives exactly the detail's graph and problems", () => {
    const derived = derivedDraft(draft);
    const definition = draftOf(draft);

    expect(derived.graph).toEqual(graphOf(definition));
    expect(derived.problems).toEqual(
      draftProblems(definition).map(({ path, message }) => ({ path, message })),
    );
    expect(someCode).not.toBe("");
    expect(JSON.stringify(derived.graph)).not.toContain(JSON.stringify(someCode).slice(1, -1));
    expect(derived.graph.nodes.some((node) => node.hasCode)).toBe(true);
    expect(derived.graph.nodes.every((node) => !("code" in node))).toBe(true);
    expect(derivedDraft(null).graph).toEqual({ nodes: [], edges: [], triggers: [], manual: null });
  });

  test("a draft write sets every synced column and bumps the revision in one fragment", () => {
    const values: (string | null)[] = ["wf_1"];
    const set = setDraft(values, draft);

    for (const column of ["draft_definition", "draft_graph", "draft_problems", "draft_differs"])
      expect(set).toContain(`${column} = `);

    expect(set).toContain("draft_revision = workflow.draft_revision + 1");
    expect(set).toContain("workflow.active_version_id");
    expect(values).toHaveLength(4);
    expect(JSON.parse(values[1] ?? "null")).toEqual(draft);
    expect(values[2]).not.toContain(JSON.stringify(someCode).slice(1, -1));
  });

  test("against a version made active in the same statement, it compares with that version", () => {
    const values: (string | null)[] = ["wf_1"];
    const set = setActive(values, "wfv_1", draft, draft);

    expect(set).toContain("active_version_id = $2");
    expect(set).toContain("draft_revision = workflow.draft_revision + 1");
    expect(set).not.toContain("workflow.active_version_id");
    expect(values.at(-1)).toBe(JSON.stringify(draft));

    const kept: (string | null)[] = ["wf_1"];
    const keep = setActive(kept, "wfv_1", draft);

    expect(keep).not.toContain("draft_revision");
    expect(keep).toContain(
      "draft_differs = (workflow.draft_definition IS DISTINCT FROM $3::jsonb)",
    );
  });

  test("a new row starts at revision 1 with a differing draft", () => {
    const values: (string | null)[] = ["wf_1"];
    const insert = insertDraft(values, null);

    expect(insert.columns).toBe(
      "draft_definition, draft_graph, draft_problems, draft_revision, draft_differs",
    );
    expect(insert.placeholders).toBe("$2::jsonb, $3::jsonb, $4::jsonb, 1, true");
    expect(values[1]).toBeNull();
  });
});
