import { afterAll, describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Pool } from "pg";
import { dropFixtures, seedWorkspace } from "./fixtures-pg.ts";

/**
 * The tables' rules for custom frameworks and structure edits (ADR 0067), on local Postgres: a
 * custom framework, requirement and control carry no catalog ids, a catalog row always does,
 * weights and strengths stay 1 to 10, and a task keeps its row when its framework or requirement
 * goes. It runs only when the database has the compliance tables at this branch's migrations;
 * otherwise it skips.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const columns = await pool.query(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'task' AND column_name = 'requirement_id'`,
    );

    if (columns.rows[0]?.n !== 1) throw new Error("no custom framework columns");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

describe.skipIf(!infra)("custom structure in the tables (ADR 0067)", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_structure_${run}`;

  const owner = {
    userId: `user_structure_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-structure-${run}@fixture.example`,
  };

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId: `none-${run}`,
      userIds: [owner.userId],
    });
    await pool.end();
  });

  let frameworks = 0;

  /** A framework without a release; a null source leaves the column to its default. */
  const insertFramework = async (source: string | null) => {
    const id = createId(ID_PREFIXES.framework);

    frameworks += 1;

    const key = `custom-acme-${frameworks}`;

    await (source === null
      ? pool.query(
          `INSERT INTO framework (id, workspace_id, key, fdis, name, score_unit, adopted_at)
           VALUES ($1, $2, $3, '{}', 'Acme Standard', 'leaf', now())`,
          [id, workspaceId, key],
        )
      : pool.query(
          `INSERT INTO framework (id, workspace_id, source, key, fdis, name, score_unit, adopted_at)
           VALUES ($1, $2, $3, $4, '{}', 'Acme Standard', 'leaf', now())`,
          [id, workspaceId, source, key],
        ));

    return id;
  };

  const insertRequirement = (frameworkId: string, source: string, catalogId: string | null) => {
    const id = createId(ID_PREFIXES.requirement);

    return pool
      .query(
        `INSERT INTO requirement (id, workspace_id, framework_id, source, catalog_id, code, sort,
           mapped, scored)
         VALUES ($1, $2, $3, $4, $5, 'ACME-1', 0, false, false)`,
        [id, workspaceId, frameworkId, source, catalogId],
      )
      .then(() => id);
  };

  const insertControl = (code: string, weight: number) => {
    const id = createId(ID_PREFIXES.control);

    return pool
      .query(
        `INSERT INTO control (id, workspace_id, source, release_id, scf_id, domain_code, name,
           description, weight)
         VALUES ($1, $2, 'custom', NULL, $3, 'CUSTOM', 'Badge audit', 'Badges are audited.', $4)`,
        [id, workspaceId, code, weight],
      )
      .then(() => id);
  };

  test("a custom framework, requirement and control need no catalog ids", async () => {
    await seedWorkspace(pool, workspaceId, [owner]);

    const frameworkId = await insertFramework("custom");
    const requirementId = await insertRequirement(frameworkId, "custom", null);
    const controlId = await insertControl("CUSTOM-1", 5);

    await pool.query(
      `INSERT INTO requirement_control (workspace_id, requirement_id, control_id, relationship,
         strength, source)
       VALUES ($1, $2, $3, 'equal', 10, 'custom')`,
      [workspaceId, requirementId, controlId],
    );

    const row = await pool.query(
      `SELECT f.release_id, r.catalog_id, r.removed_at, l.removed_at AS link_removed_at
         FROM requirement r
         JOIN framework f ON f.id = r.framework_id
         JOIN requirement_control l ON l.requirement_id = r.id
        WHERE r.id = $1`,
      [requirementId],
    );

    expect(row.rows).toEqual([
      { release_id: null, catalog_id: null, removed_at: null, link_removed_at: null },
    ]);
  });

  test("a catalog row without its catalog id is refused, and source defaults to catalog", async () => {
    // Left out, the source is `catalog`, which needs a release.
    await expect(insertFramework(null)).rejects.toThrow(/framework_source_release/);

    const frameworkId = await insertFramework("custom");

    await expect(insertRequirement(frameworkId, "catalog", null)).rejects.toThrow(
      /requirement_source_catalog/,
    );
    await expect(insertRequirement(frameworkId, "custom", "scf-req-1")).rejects.toThrow(
      /requirement_source_catalog/,
    );
  });

  test("a control's weight and a link's strength stay between 1 and 10", async () => {
    await expect(insertControl("CUSTOM-11", 11)).rejects.toThrow(/control_weight/);
    await expect(insertControl("CUSTOM-0", 0)).rejects.toThrow(/control_weight/);

    const frameworkId = await insertFramework("custom");
    const requirementId = await insertRequirement(frameworkId, "custom", null);
    const controlId = await insertControl("CUSTOM-2", 10);

    await expect(
      pool.query(
        `INSERT INTO requirement_control (workspace_id, requirement_id, control_id, relationship,
           strength, source)
         VALUES ($1, $2, $3, 'equal', 0, 'custom')`,
        [workspaceId, requirementId, controlId],
      ),
    ).rejects.toThrow(/requirement_control_strength/);
  });

  test("a task keeps its row when its requirement or framework goes", async () => {
    const frameworkId = await insertFramework("custom");
    const requirementId = await insertRequirement(frameworkId, "custom", null);
    const taskId = createId(ID_PREFIXES.task);

    await pool.query(
      `INSERT INTO task (id, workspace_id, title, framework_id, requirement_id)
       VALUES ($1, $2, 'Write the badge policy', $3, $4)`,
      [taskId, workspaceId, frameworkId, requirementId],
    );

    const links = async () =>
      (await pool.query("SELECT framework_id, requirement_id FROM task WHERE id = $1", [taskId]))
        .rows;

    expect(await links()).toEqual([{ framework_id: frameworkId, requirement_id: requirementId }]);

    await pool.query("DELETE FROM requirement WHERE id = $1", [requirementId]);

    expect(await links()).toEqual([{ framework_id: frameworkId, requirement_id: null }]);

    await pool.query("DELETE FROM framework WHERE id = $1", [frameworkId]);

    expect(await links()).toEqual([{ framework_id: null, requirement_id: null }]);
  });
});
