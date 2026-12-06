import type { JsonValue } from "@comp/workflows/json";
import type { Pool } from "pg";
import { draftOf, draftProblems, graphOf } from "./workflow-draft.ts";

/**
 * The synced draft columns of `workflow` (ADR 0042): `draft_graph` (the draft without step code,
 * as `WorkflowGraph`), `draft_problems`, `draft_differs` and `draft_revision`. Electric syncs them
 * so the editor draws the draft from local data; `draft_definition` (with the code) never syncs.
 *
 * This module is the only writer of `draft_definition`: every SQL statement that writes it takes
 * its fragment from here, so the derived columns change in the same statement, and so in the same
 * transaction and txid. `workflow-draft-columns.test.ts` fails when other SQL writes the column.
 */

/** A positional parameter list a statement is being built with; `$n` is its new length. */
interface Values {
  readonly length: number;
  push(...items: (string | null)[]): number;
}

const push = (values: Values, value: string | null) => {
  values.push(value);

  return `$${values.length}`;
};

const jsonText = (value: JsonValue | null) => (value === null ? null : JSON.stringify(value));

/** The graph and the problems of a stored draft, as the workflow detail derives them. */
export function derivedDraft(stored: JsonValue | null) {
  const draft = draftOf(stored);

  return {
    graph: graphOf(draft),
    problems: draftProblems(draft).map(({ path, message }) => ({ path, message })),
  };
}

const derivedParams = (values: Values, stored: JsonValue | null) => {
  const { graph, problems } = derivedDraft(stored);

  return {
    definition: push(values, jsonText(stored)),
    graph: push(values, JSON.stringify(graph)),
    problems: push(values, JSON.stringify(problems)),
  };
};

/** True when `draft` (a SQL expression) is not the row's active version's definition. */
const differsFromActive = (draft: string) =>
  `(workflow.active_version_id IS NULL OR ${draft} IS DISTINCT FROM
     (SELECT v.definition FROM workflow_version v WHERE v.id = workflow.active_version_id))`;

/**
 * What a new row's `INSERT INTO workflow (…, ${columns}) VALUES (…, ${placeholders})` adds. A new
 * row has no active version, so its draft differs; set the active version with `setActive`.
 */
export function insertDraft(values: Values, stored: JsonValue | null) {
  const params = derivedParams(values, stored);

  return {
    columns: "draft_definition, draft_graph, draft_problems, draft_revision, draft_differs",
    placeholders: `${params.definition}::jsonb, ${params.graph}::jsonb, ${params.problems}::jsonb, 1, true`,
  };
}

/**
 * The `SET` fragment of an `UPDATE workflow` (not aliased) that writes the draft. It bumps the
 * revision, and compares the new draft with the active version: the row's current one, or
 * `versionDefinition` when the same statement makes that version active.
 */
export function setDraft(
  values: Values,
  stored: JsonValue | null,
  versionDefinition?: JsonValue,
): string {
  const params = derivedParams(values, stored);
  const draft = `${params.definition}::jsonb`;

  const differs =
    versionDefinition === undefined
      ? differsFromActive(draft)
      : `(${draft} IS DISTINCT FROM ${push(values, JSON.stringify(versionDefinition))}::jsonb)`;

  return [
    `draft_definition = ${draft}`,
    `draft_graph = ${params.graph}::jsonb`,
    `draft_problems = ${params.problems}::jsonb`,
    "draft_revision = workflow.draft_revision + 1",
    `draft_differs = ${differs}`,
  ].join(", ");
}

/**
 * The `SET` fragment of an `UPDATE workflow` that makes a version active. It keeps the draft, or
 * writes `draft` when given (Reset to default, a preset update of an unchanged draft); either way
 * `draft_differs` compares the draft with that version's definition.
 */
export function setActive(
  values: Values,
  versionId: string,
  versionDefinition: JsonValue,
  draft?: JsonValue | null,
) {
  const active = `active_version_id = ${push(values, versionId)}`;

  if (draft !== undefined) return `${active}, ${setDraft(values, draft, versionDefinition)}`;

  return `${active}, draft_differs = (workflow.draft_definition IS DISTINCT FROM ${push(values, JSON.stringify(versionDefinition))}::jsonb)`;
}

/** Rows a startup pass derives per query. */
const BACKFILL_PAGE = 200;

/**
 * Derives the synced columns of rows written before they existed (`draft_revision = 0`), once:
 * a derived row has revision 1 or more, so later starts find nothing. A row a writer changes
 * meanwhile is skipped by the `draft_revision = 0` guard; the writer derived it already.
 */
export async function backfillDraftColumns(pool: Pool): Promise<number> {
  let done = 0;

  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another.
    const rows = await pool.query<{ id: string; draft_definition: JsonValue | null }>(
      "SELECT id, draft_definition FROM workflow WHERE draft_revision = 0 ORDER BY id LIMIT $1",
      [BACKFILL_PAGE],
    );

    for (const row of rows.rows) {
      const { graph, problems } = derivedDraft(row.draft_definition);

      // oxlint-disable-next-line no-await-in-loop -- small pages, in order.
      const updated = await pool.query(
        `UPDATE workflow SET draft_graph = $2::jsonb, draft_problems = $3::jsonb,
                draft_differs = ${differsFromActive("workflow.draft_definition")},
                draft_revision = 1
          WHERE id = $1 AND draft_revision = 0`,
        [row.id, JSON.stringify(graph), JSON.stringify(problems)],
      );

      done += updated.rowCount ?? 0;
    }

    if (rows.rows.length < BACKFILL_PAGE) return done;
  }
}
