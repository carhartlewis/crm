import { CodeStorageError } from "@comp/core/code-storage";
import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { afterAll, describe, expect, test } from "bun:test";
import { Pool } from "pg";
import { Effect } from "effect";
import { prismaFieldStore } from "../fields/fields-store-pg.ts";
import { pgWorkflowAdminStore } from "./workflow-admin-store-pg.ts";
import { backfillDraftColumns, derivedDraft } from "./workflow-draft-columns-pg.ts";
import { definitionJson } from "./workflow-store.ts";
import { retiredPresetByKey } from "@comp/workflows/presets";

/**
 * The admin store's SQL and "Fill the rest"'s count on a real Postgres. It never touches the app
 * database by default: point WORKFLOW_TEST_DATABASE_URL at a local database with this branch's
 * migrations. The suite skips when the database or the `workflow_chat` table is missing.
 */

const DATABASE_URL =
  process.env["WORKFLOW_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.workflow_chat') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no workflow_chat table");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const connected = await connect();

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

afterAll(async () => {
  await connected?.end();
});

describe.skipIf(!connected)("the admin store on Postgres", () => {
  // SAFETY: the suite is skipped when `connected` is null, so its tests only run with a pool.
  const pool = connected as Pool;
  const snapshots: Record<string, string>[] = [];
  let refuseArchive = false;
  const heads = new Map<string, string>();

  const store = pgWorkflowAdminStore(pool, {
    provision: async () => {},
    commit: async (repo, files) => {
      if (refuseArchive) throw new Error("Storage unavailable");

      // As code.storage does: files that match the head are refused with 412.
      const text = JSON.stringify(files);

      if (heads.get(repo) === text) throw new CodeStorageError(412, "precondition_failed");

      heads.set(repo, text);
      snapshots.push({ ...files });

      return "commit";
    },
  });

  const workspaceId = `ws_test_${crypto.randomUUID()}`;
  const userId = `user_test_${crypto.randomUUID()}`;
  const workflowId = createId(ID_PREFIXES.workflow);

  afterAll(async () => {
    await pool.query("DELETE FROM workspace WHERE id = $1", [workspaceId]);
    await pool.query('DELETE FROM "user" WHERE id = $1', [userId]);
  });

  test("drafts, checkpoints, publish, versions, runs and the chat session", async () => {
    await pool.query(
      `INSERT INTO workspace (id, name, slug, website, "createdAt") VALUES ($1, 'Test', $1, 'https://test.example', now())`,
      [workspaceId],
    );
    await pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Tess', $1 || '@example.com', true, now(), now())`,
      [userId],
    );
    await pool.query(
      `INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'admin', now())`,
      [`mem_${crypto.randomUUID()}`, workspaceId, userId],
    );

    expect(await run(store.role(workspaceId, userId))).toBe("admin");

    // A combined role reads as its strongest, as in the compliance API and the web list.
    await pool.query(`UPDATE "member" SET role = 'member,admin' WHERE "userId" = $1`, [userId]);

    expect(await run(store.role(workspaceId, userId))).toBe("admin");
    expect((await run(store.users([userId]))).get(userId)?.name).toBe("Tess");

    const created = await run(
      store.createWorkflow({
        id: workflowId,
        workspaceId,
        name: "Test",
        description: "",
        draftDefinition: { nodes: [], edges: [], triggers: [], manual: null },
        createdBy: userId,
      }),
    );

    expect(created.created).toBe(true);
    expect(created.txid).toBeGreaterThan(0);
    expect(
      (
        await run(
          store.createWorkflow({
            id: workflowId,
            workspaceId,
            name: "x",
            description: "",
            draftDefinition: null,
            createdBy: userId,
          }),
        )
      ).created,
    ).toBe(false);

    refuseArchive = true;

    const archiveFailed = await run(
      Effect.flip(
        store.editDraft(
          workspaceId,
          workflowId,
          { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
          2,
          () => ({
            ok: true,
            draft: { name: "unsaved" },
            label: "Refused",
            rename: { name: "unsaved" },
          }),
        ),
      ),
    );

    // The archive's failure is a store failure, and the draft is not saved.
    expect(archiveFailed.cause).toMatchObject({ message: "Storage unavailable" });
    expect((await run(store.workflow(workspaceId, workflowId)))?.name).toBe("Test");
    refuseArchive = false;

    // Three edits keep two checkpoints; undo puts back the draft before the newest edit.
    for (const name of ["one", "two", "three"]) {
      // oxlint-disable-next-line no-await-in-loop -- edits are ordered.
      const edited = await run(
        store.editDraft(
          workspaceId,
          workflowId,
          { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
          2,
          () => ({ ok: true, draft: { name }, label: `Set ${name}`, rename: { name } }),
        ),
      );

      expect(edited?.ok).toBe(true);
    }

    const kept = await pool.query(
      "SELECT count(*)::int AS count FROM workflow_draft_checkpoint WHERE workflow_id = $1",
      [workflowId],
    );

    expect(kept.rows[0]?.count).toBe(2);
    expect((await run(store.workflow(workspaceId, workflowId)))?.name).toBe("three");

    expect(await run(store.undoDraft(workspaceId, workflowId))).toEqual({
      txid: expect.any(Number),
    });
    expect((await run(store.workflow(workspaceId, workflowId)))?.draftDefinition).toEqual({
      name: "two",
    });

    expect(snapshots.map((files) => JSON.parse(files["draft.json"] ?? "null").name)).toEqual([
      "one",
      "two",
      "three",
      "two",
    ]);

    // A rename leaves the draft as it is, so its archive is unchanged: the rename still saves.
    const renamed = await run(
      store.editDraft(
        workspaceId,
        workflowId,
        { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
        2,
        () => ({ ok: true, draft: { name: "two" }, label: "Renamed", rename: { name: "Two" } }),
      ),
    );

    expect(renamed?.ok).toBe(true);
    expect((await run(store.workflow(workspaceId, workflowId)))?.name).toBe("Two");

    const refused = await run(
      store.editDraft(
        workspaceId,
        workflowId,
        { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
        2,
        () => ({ ok: false, error: "no" }),
      ),
    );

    expect(refused).toEqual({ ok: false, error: "no" });
    expect(
      await run(
        store.editDraft("ws_other", workflowId, { id: "x", createdBy: null }, 2, () => ({
          ok: false,
          error: "no",
        })),
      ),
    ).toBeNull();

    // Publish: next revision, trigger rows, status, customized.
    const triggerId = createId(ID_PREFIXES.workflow_trigger);
    const versionId = createId(ID_PREFIXES.workflow_version);

    const published = await run(
      store.publish(workspaceId, workflowId, (locked, triggers) => {
        expect(locked.id).toBe(workflowId);
        expect(triggers).toEqual([]);

        return {
          ok: true,
          plan: {
            version: {
              id: versionId,
              definition: { v: 1 },
              source: "member",
              publishedBy: userId,
              note: "First",
            },
            patch: { status: "active", customizedAt: new Date() },
            triggers: {
              enable: [],
              disable: [],
              add: [
                {
                  id: triggerId,
                  workspaceId,
                  workflowId,
                  type: "event",
                  config: { event: "company.created" },
                  enabled: true,
                  nextRunAt: null,
                },
              ],
            },
          },
        };
      }),
    );

    expect(published).toMatchObject({ ok: true, value: { revision: 1 } });

    const after = await run(store.workflow(workspaceId, workflowId));

    expect(after).toMatchObject({ status: "active", activeVersionId: versionId });
    expect(after?.customizedAt).toBeInstanceOf(Date);
    expect((await run(store.versions(workflowId))).map((version) => version.revision)).toEqual([1]);
    expect((await run(store.version(workflowId, versionId)))?.note).toBe("First");

    const second = await run(
      store.publish(workspaceId, workflowId, (_, triggers) => ({
        ok: true,
        plan: {
          version: {
            id: createId(ID_PREFIXES.workflow_version),
            definition: { v: 2 },
            source: "member",
            publishedBy: userId,
            note: "",
          },
          patch: { status: "paused" },
          triggers: { enable: [], disable: triggers.map((row) => row.id), add: [] },
        },
      })),
    );

    expect(second).toMatchObject({ ok: true, value: { revision: 2 } });

    const trigger = await pool.query("SELECT enabled FROM workflow_trigger WHERE id = $1", [
      triggerId,
    ]);

    expect(trigger.rows[0]?.enabled).toBe(false);

    const paused = await run(
      store.updateWorkflow(workspaceId, workflowId, { status: "active" }, ["draft"]),
    );

    expect(paused.changed).toBe(false);
    expect(
      (
        await run(
          store.updateWorkflow(
            workspaceId,
            workflowId,
            { status: "active", clearSuspension: true },
            ["paused"],
          ),
        )
      ).changed,
    ).toBe(true);
    expect(await run(store.presetWorkflow(workspaceId, "fill-field"))).toBeNull();

    // Runs and their details.
    const runId = createId(ID_PREFIXES.workflow_run);

    await pool.query(
      `INSERT INTO workflow_run (id, workspace_id, workflow_id, version_id, trigger_type, subject_kind, subject_id, input)
       VALUES ($1, $2, $3, $4, 'manual', 'company', 'com_1', '{"a":1}'::jsonb)`,
      [runId, workspaceId, workflowId, versionId],
    );
    await pool.query(
      `INSERT INTO workflow_step_run (id, workspace_id, run_id, node_key, node_name, log)
       VALUES ($1, $2, $3, 'load', 'Load', 'hello')`,
      [createId(ID_PREFIXES.workflow_step_run), workspaceId, runId],
    );
    await pool.query(
      `INSERT INTO workflow_step_item (id, workspace_id, run_id, node_key, "index", items)
       VALUES ($1, $2, $3, 'load', 0, '["com_1"]'::jsonb)`,
      [createId(ID_PREFIXES.workflow_step_item), workspaceId, runId],
    );

    expect(await run(store.run(workspaceId, runId))).toMatchObject({
      input: { a: 1 },
      subjectId: "com_1",
    });
    expect(await run(store.run("ws_other", runId))).toBeNull();
    expect((await run(store.latestRun(workflowId, false)))?.id).toBe(runId);
    expect(await run(store.latestRun(workflowId, true))).toBeNull();
    expect((await run(store.steps(runId)))[0]).toMatchObject({ nodeKey: "load", log: "hello" });
    expect((await run(store.items(runId)))[0]).toMatchObject({ index: 0, items: ["com_1"] });
    expect((await run(store.subjectRuns(workspaceId, "company", "com_1", 10)))[0]).toMatchObject({
      id: runId,
      workflowName: "Two",
    });

    // One chat session per workflow and member: the first save wins.
    const row = { workspaceId, workflowId, userId };

    expect(
      await run(
        store.saveChatSession({
          ...row,
          id: createId(ID_PREFIXES.workflow_chat),
          sessionId: "ses_1",
        }),
      ),
    ).toBe("ses_1");
    expect(
      await run(
        store.saveChatSession({
          ...row,
          id: createId(ID_PREFIXES.workflow_chat),
          sessionId: "ses_2",
        }),
      ),
    ).toBe("ses_1");
    expect(await run(store.chatSession(workflowId, userId))).toBe("ses_1");
  });

  test("every draft write moves the synced draft columns in its own transaction (ADR 0042)", async () => {
    const preset = retiredPresetByKey("fill-field");

    if (!preset) throw new Error("fill-field preset missing");

    const full = definitionJson(preset.definition);
    const id = createId(ID_PREFIXES.workflow);

    /** The synced columns, and whether the row's last write is the transaction `txid`. */
    const synced = async (txid?: number) => {
      const row = (
        await pool.query<{
          draft_graph: unknown;
          draft_problems: unknown;
          draft_differs: boolean;
          draft_revision: number;
          xmin: string;
        }>(
          "SELECT draft_graph, draft_problems, draft_differs, draft_revision, xmin::text FROM workflow WHERE id = $1",
          [id],
        )
      ).rows[0];

      if (txid !== undefined) expect(row?.xmin).toBe(String(txid));

      return row;
    };

    const created = await run(
      store.createWorkflow({
        id,
        workspaceId,
        name: "Synced",
        description: "",
        draftDefinition: full,
        createdBy: userId,
      }),
    );

    expect(await synced(created.txid)).toMatchObject({
      draft_graph: derivedDraft(full).graph,
      draft_problems: derivedDraft(full).problems,
      draft_differs: true,
      draft_revision: 1,
    });
    expect(JSON.stringify((await synced())?.draft_graph)).not.toContain('"code"');

    const empty = { nodes: [], edges: [], triggers: [], manual: null };

    const edited = await run(
      store.editDraft(
        workspaceId,
        id,
        { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
        5,
        () => ({ ok: true, draft: empty, label: "Clear" }),
      ),
    );

    expect(edited?.ok).toBe(true);
    expect(await synced(edited?.ok ? edited.txid : -1)).toMatchObject({
      draft_graph: derivedDraft(empty).graph,
      draft_problems: derivedDraft(empty).problems,
      draft_revision: 2,
    });

    const undone = await run(store.undoDraft(workspaceId, id));

    expect(await synced(undone?.txid)).toMatchObject({
      draft_graph: derivedDraft(full).graph,
      draft_revision: 3,
      draft_differs: true,
    });

    // Publishing the draft as it is: no draft write, but it no longer differs.
    const published = await run(
      store.publish(workspaceId, id, () => ({
        ok: true,
        plan: {
          version: {
            id: createId(ID_PREFIXES.workflow_version),
            definition: full,
            source: "member",
            publishedBy: userId,
            note: "v1",
          },
          patch: { status: "active" },
          triggers: { enable: [], disable: [], add: [] },
        },
      })),
    );

    expect(await synced(published?.ok ? published.txid : -1)).toMatchObject({
      draft_differs: false,
      draft_revision: 3,
    });
    expect((await run(store.workflow(workspaceId, id)))?.draftRevision).toBe(3);

    // An edit after publishing differs from the active version; editing back does not.
    for (const [draft, differs, revision] of [
      [empty, true, 4],
      [full, false, 5],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- edits are ordered.
      const write = await run(
        store.editDraft(
          workspaceId,
          id,
          { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
          5,
          () => ({ ok: true, draft, label: "Edit" }),
        ),
      );

      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(await synced(write?.ok ? write.txid : -1)).toMatchObject({
        draft_differs: differs,
        draft_revision: revision,
      });
    }

    // Reset to default writes the draft with the version it makes active.
    const reset = await run(
      store.publish(workspaceId, id, () => ({
        ok: true,
        plan: {
          version: {
            id: createId(ID_PREFIXES.workflow_version),
            definition: empty,
            source: "preset_reset",
            publishedBy: null,
            note: "Reset",
          },
          patch: { status: "active", draftDefinition: empty },
          triggers: { enable: [], disable: [], add: [] },
        },
      })),
    );

    expect(await synced(reset?.ok ? reset.txid : -1)).toMatchObject({
      draft_graph: derivedDraft(empty).graph,
      draft_differs: false,
      draft_revision: 6,
    });

    // A row from before the columns is derived once at start.
    await pool.query(
      `UPDATE workflow SET draft_definition = $2::jsonb, draft_revision = 0,
              draft_graph = DEFAULT, draft_problems = DEFAULT, draft_differs = DEFAULT
        WHERE id = $1`,
      [id, JSON.stringify(full)],
    );

    expect(await backfillDraftColumns(pool)).toBeGreaterThanOrEqual(1);
    expect(await synced()).toMatchObject({
      draft_graph: derivedDraft(full).graph,
      draft_problems: derivedDraft(full).problems,
      draft_differs: true,
      draft_revision: 1,
    });
    expect(await backfillDraftColumns(pool)).toBe(0);
  });

  test("Fill the rest counts empty, unarchived records; refill adds agent values", async () => {
    const fields = prismaFieldStore(createDb(pool));
    const fieldId = createId(ID_PREFIXES.field_definition);
    const [empty, member, agent, archived] = [0, 1, 2, 3].map(() => createId(ID_PREFIXES.company));

    await Promise.all(
      (
        [
          [empty, null],
          [member, null],
          [agent, null],
          [archived, new Date()],
        ] as const
      ).map(([id, archivedAt]) =>
        pool.query(
          "INSERT INTO company (id, workspace_id, name, archived_at) VALUES ($1, $2, 'Co', $3)",
          [id, workspaceId, archivedAt],
        ),
      ),
    );

    await pool.query(
      `INSERT INTO field_definition (id, workspace_id, entity, key, label, type, agent_filled)
       VALUES ($1, $2, 'company', 'stage', 'Stage', 'text', true)`,
      [fieldId, workspaceId],
    );

    await Promise.all(
      (
        [
          [member, "member"],
          [agent, "agent"],
        ] as const
      ).map(([recordId, setBy]) =>
        pool.query(
          `INSERT INTO field_value (id, workspace_id, field_id, record_id, text, set_by) VALUES ($1, $2, $3, $4, 'Seed', $5)`,
          [createId(ID_PREFIXES.field_value), workspaceId, fieldId, recordId, setBy],
        ),
      ),
    );

    const field = await run(fields.read((tx) => tx.definition(workspaceId, fieldId)));

    if (!field) throw new Error("field missing");

    expect(await run(fields.read((tx) => tx.fillCount(workspaceId, field, false)))).toBe(1);
    expect(await run(fields.read((tx) => tx.fillCount(workspaceId, field, true)))).toBe(2);

    // A select value whose option is archived reads as empty to the agent, so it counts.
    const selectId = createId(ID_PREFIXES.field_definition);
    const [live, gone] = [0, 1].map(() => createId(ID_PREFIXES.field_option));

    await pool.query(
      `INSERT INTO field_definition (id, workspace_id, entity, key, label, type, agent_filled)
       VALUES ($1, $2, 'company', 'tier', 'Tier', 'select', true)`,
      [selectId, workspaceId],
    );

    await pool.query(
      `INSERT INTO field_option (id, workspace_id, field_id, label, archived_at)
       VALUES ($1, $3, $4, 'Gold', NULL), ($2, $3, $4, 'Tin', now())`,
      [live, gone, workspaceId, selectId],
    );

    await pool.query(
      `INSERT INTO field_value (id, workspace_id, field_id, record_id, option_id, set_by)
       VALUES ($1, $3, $4, $5, $6, 'member'), ($2, $3, $4, $7, $8, 'member')`,
      [
        createId(ID_PREFIXES.field_value),
        createId(ID_PREFIXES.field_value),
        workspaceId,
        selectId,
        member,
        live,
        agent,
        gone,
      ],
    );

    const select = await run(fields.read((tx) => tx.definition(workspaceId, selectId)));

    if (!select) throw new Error("select field missing");

    // `empty` and `agent` (its option is archived); `member` has a live option.
    expect(await run(fields.read((tx) => tx.fillCount(workspaceId, select, false)))).toBe(2);
  });
});
