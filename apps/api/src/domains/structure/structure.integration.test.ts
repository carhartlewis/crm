import { afterAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import { utcDay } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import { Pool, type QueryResultRow } from "pg";
import type { ComplianceDeps } from "../compliance/context-pg.ts";
import { createMemoryComplianceFiles } from "../compliance/files-adapter.ts";
import { dropFixtures, seedCatalog, seedWorkspace } from "../compliance/fixtures-pg.ts";
import { complianceServices } from "../compliance/testing.ts";
import { pgHubStore } from "../hub/hub-store-pg.ts";
import type { DeliveryKey } from "../hub/hub-store.ts";
import { LISTENERS } from "../hub/listeners/index.ts";
import { holdOutbox, makeTestHub } from "../hub/testing.ts";
import { hubWriters } from "../hub/writers/index.ts";

/**
 * Structure edits on local Postgres (ADR 0067): a custom framework with its own requirements,
 * controls, links and evidence items scores like a catalog one; removals and restores move scope
 * and score at once; catalog edits survive archive, restore and adopting another framework; and
 * only owners and admins make them. The real hub runs its listeners over the events. It runs only
 * when the database has this branch's migrations; otherwise it skips.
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
        WHERE table_schema = 'public' AND table_name = 'requirement' AND column_name = 'removed_at'`,
    );

    const hub = await pool.query("SELECT to_regclass('public.hub_delivery') IS NOT NULL AS ready");

    if (columns.rows[0]?.n !== 1 || !hub.rows[0]?.ready) throw new Error("no structure columns");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

// The suites that dispatch take turns on the shared outbox, and on the newest catalog release.
const releaseOutbox = await holdOutbox(infra ? DATABASE_URL : null);

afterAll(releaseOutbox);

const ok = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const fails = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

// The suite body runs even when it is skipped, so the client exists only with a pool.
const infraDb = infra ? createDb(infra) : null;

/** A second focal document of the fixture release: HIPAA, which maps IAC-02 and HRS-05. */
const HIPAA_FDI = "usa-federal-law-hipaa-security-rule-2013";

async function seedHipaa(pool: Pool, releaseId: string) {
  await pool.query(
    `INSERT INTO scf_framework (release_id, id, name) VALUES ($1, $2, 'HIPAA Security Rule')`,
    [releaseId, HIPAA_FDI],
  );

  const requirements = [
    ["164.308(a)(1)", "IAC-02"],
    ["164.308(a)(3)", "HRS-05"],
  ] as const;

  for (const [sort, [code, control]] of requirements.entries()) {
    const id = `${HIPAA_FDI}:${code}`;

    // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
    await pool.query(
      `INSERT INTO scf_requirement (release_id, id, framework_id, source_id, name, text, sort,
         text_source, mapped, content_sha256)
       VALUES ($1, $2, $3, $4, $5, 'The standard.', $6, 'hhs', true, 'fixture')`,
      [releaseId, id, HIPAA_FDI, code, `Standard ${code}`, sort],
    );

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await pool.query(
      `INSERT INTO scf_requirement_control (release_id, requirement_id, control_id, relationship,
         strength)
       VALUES ($1, $2, $3, 'equal', 10)`,
      [releaseId, id, control],
    );
  }
}

describe.skipIf(!infra)("structure edits on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const releaseId = `fixture-structure-${run}`;
  const workspaceId = `ws_structure_edits_${run}`;

  const owner = {
    userId: `user_struct_owner_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-struct-${run}@fixture.example`,
  };

  const member = {
    userId: `user_struct_member_${run}`,
    role: "member" as const,
    name: "Max Member",
    email: `max-struct-${run}@fixture.example`,
  };

  const asOwner = { userId: owner.userId, activeWorkspaceId: workspaceId };
  const asMember = { userId: member.userId, activeWorkspaceId: workspaceId };

  const delivers: DeliveryKey[] = [];
  const logs: string[] = [];

  const hub = makeTestHub({
    store: pgHubStore(pool, db, () => createId(ID_PREFIXES.hub_delivery)),
    listeners: LISTENERS,
    writers: hubWriters,
    jobs: {
      deliver: (key) =>
        Effect.sync(() => {
          delivers.push(key);
        }),
      reconcile: () => Effect.void,
      wake: () => Effect.void,
    },
    runs: null,
    log: (message) => {
      logs.push(message);
    },
  });

  const deps: ComplianceDeps = {
    db,
    hub: { record: hub.recordIn, wake: () => {} },
    files: createMemoryComplianceFiles(),
    now: () => new Date(),
    newId: (prefix) => createId(prefix),
  };

  const { compliance, structure, reads, controls, evidence, tasks } = complianceServices(deps);

  /**
   * Two writes at once: while armed, the first event of `type` in each write waits until the
   * other write records one too, so both have written and neither has committed. A write that
   * arrives alone goes on after a short wait, so a write blocked on a lock never stalls the test.
   */
  let gate: { readonly type: string; readonly waiting: (() => void)[] } | null = null;

  const racing = complianceServices({
    ...deps,
    hub: {
      record: async (tx, event) => {
        const open = gate;

        if (open && event.type === open.type) {
          await new Promise<void>((resolve) => {
            open.waiting.push(resolve);

            if (open.waiting.length < 2) {
              setTimeout(resolve, 400);

              return;
            }

            gate = null;

            for (const release of open.waiting) release();
          });
        }

        await deps.hub.record(tx, event);
      },
      wake: () => {},
    },
  });

  /** Runs both writes at once, held at their first event of `type`. */
  async function race<A, B, E1, E2>(
    type: string,
    first: Effect.Effect<A, E1>,
    second: Effect.Effect<B, E2>,
  ) {
    gate = { type, waiting: [] };

    try {
      return await Promise.all([ok(first), ok(second)]);
    } finally {
      gate = null;
    }
  }

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId,
      userIds: [owner.userId, member.userId],
    });
    await pool.end();
  });

  /** Dispatch and deliver until the workspace's events are all handled, with no failure. */
  async function drain() {
    for (let round = 0; round < 40; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another.
      const dispatched = await hub.dispatch();

      const keys = new Map(
        delivers
          .splice(0)
          .filter((key) => key.workspaceId === workspaceId)
          .map((key) => [`${key.listener}:${key.subjectKey}`, key]),
      );

      for (const key of keys.values()) {
        // oxlint-disable-next-line no-await-in-loop -- in order, as the queue would.
        await hub.deliver(key);
      }

      if (dispatched.events === 0 && keys.size === 0) break;
    }

    const open = await pool.query(
      `SELECT listener, status, error FROM hub_delivery
        WHERE workspace_id = $1 AND status <> 'done' AND listener = ANY($2)`,
      [workspaceId, LISTENERS.map((listener) => listener.id)],
    );

    expect({ open: open.rows, logs: logs.splice(0) }).toEqual({ open: [], logs: [] });
  }

  const rows = async <T extends object>(sql: string, params: readonly unknown[] = []) =>
    (await pool.query<T & QueryResultRow>(sql, [workspaceId, ...params])).rows;

  const control = async (code: string) =>
    (
      await rows<{ id: string; state: string; in_scope: boolean; evidence_status: string }>(
        `SELECT id, state, in_scope, evidence_status FROM control
          WHERE workspace_id = $1 AND scf_id = $2`,
        [code],
      )
    )[0];

  const score = async (framework: string) => {
    const { percent, met, scored } = await ok(reads.frameworkScore(asOwner, framework));

    return { percent, met, scored };
  };

  let customId = "";
  let customKey = "";
  let requirementIds: readonly string[] = [];
  let badgeId = "";

  test("an owner builds a custom framework, control, links and evidence, and it scores", async () => {
    await seedCatalog(pool, releaseId);
    await seedHipaa(pool, releaseId);
    await seedWorkspace(pool, workspaceId, [owner, member]);

    const created = await ok(
      structure.createFramework(asOwner, {
        name: "Acme Security Standard",
        description: "What Acme promises its customers.",
        requirements: [
          { code: "ACME-1", name: "Physical security" },
          { code: "ACME-1.1", name: "Badges", parent_code: "ACME-1" },
          // An SCF control the workspace does not hold yet comes from the catalog.
          { code: "ACME-2", name: "Onboarding", controls: [{ control: "hrs-05" }] },
        ],
      }),
    );

    customId = created.id;
    customKey = created.key;
    requirementIds = created.requirement_ids;
    expect(created.key).toBe("custom-acme-security-standard");
    expect(created.requirement_ids).toHaveLength(3);

    const badge = await ok(
      structure.createControl(asOwner, {
        name: "Badge audit",
        description: "Badges are audited every quarter.",
        code: "badge-1",
        cadence: "quarterly",
      }),
    );

    badgeId = badge.id;
    expect(badge.code).toBe("BADGE-1");

    // The same code twice, and an SCF-shaped code, are refused.
    expect(
      await fails(
        structure.createControl(asOwner, { name: "Again", description: "x", code: "BADGE-1" }),
      ),
    ).toMatchObject({ _tag: "Invalid" });
    expect(
      await fails(
        structure.createControl(asOwner, { name: "SCF", description: "x", code: "IAC-02" }),
      ),
    ).toMatchObject({ _tag: "Invalid" });

    const linked = await ok(
      structure.linkControls(asOwner, requirementIds[1] ?? "", [{ control: "BADGE-1" }]),
    );

    expect(linked.controls).toEqual([{ id: badgeId, code: "BADGE-1" }]);

    // HRS-05 came with its ERL item; the custom item takes the code of its control's domain.
    const pulled = await rows<{ code: string }>(
      `SELECT e.code FROM evidence e
         JOIN evidence_control ec ON ec.evidence_id = e.id
         JOIN control c ON c.id = ec.control_id
        WHERE e.workspace_id = $1 AND c.scf_id = 'HRS-05'`,
    );

    expect(pulled.map((row) => row.code)).toEqual(["E-HRS-17"]);

    const item = await ok(
      structure.addEvidenceItem(asOwner, {
        control_ids: [badgeId],
        name: "Badge audit log",
        frequency: "quarterly",
      }),
    );

    expect(item.code).toBe("E-CUSTOM-C1");

    // Scope and state are right at once, before the hub runs.
    expect(await control("BADGE-1")).toMatchObject({ in_scope: true, evidence_status: "none" });
    expect(await control("HRS-05")).toMatchObject({ in_scope: true });

    await ok(
      evidence.addProof(asOwner, item.id, {
        id: createId(ID_PREFIXES.evidence_proof),
        summary: "The quarter's badge audit log.",
      }),
    );
    await ok(controls.updateControl(asOwner, badgeId, { status: "implemented" }));
    await drain();

    expect(await control("BADGE-1")).toMatchObject({ state: "passing" });

    // ACME-1 has no link, so its child is the leaf; ACME-2's HRS-05 is not started.
    expect(await score(customId)).toEqual({ percent: 38, met: 1, scored: 2 });

    const listed = await ok(reads.requirements(asOwner, { framework: customKey }));

    expect(
      listed.requirements.map((row) => [row.code, row.mapped, row.scored, row.links.length]),
    ).toEqual([
      ["ACME-1", false, false, 0],
      ["ACME-1.1", true, true, 1],
      ["ACME-2", true, true, 1],
    ]);
    expect(listed.requirements[1]?.links[0]).toMatchObject({
      control_id: badgeId,
      code: "BADGE-1",
      source: "custom",
      relationship: "equal",
      strength: 10,
    });

    const frameworks = await ok(reads.frameworks(asOwner));

    expect(frameworks.adopted.find((row) => row.id === customId)).toMatchObject({
      source: "custom",
      description: "What Acme promises its customers.",
      percent: 38,
    });

    // The hub wrote today's score for the framework it saw adopted and changed.
    expect(
      await rows(
        "SELECT percent FROM framework_score_day WHERE workspace_id = $1 AND framework_id = $2 AND day = $3",
        [customId, utcDay(new Date())],
      ),
    ).toEqual([{ percent: 38 }]);
  });

  test("a member cannot change a framework's structure", async () => {
    expect(await fails(structure.createFramework(asMember, { name: "Mine" }))).toMatchObject({
      _tag: "Forbidden",
    });
    expect(
      await fails(structure.removeRequirement(asMember, requirementIds[2] ?? "")),
    ).toMatchObject({ _tag: "Forbidden" });
    expect(
      await fails(structure.createControl(asMember, { name: "x", description: "y" })),
    ).toMatchObject({ _tag: "Forbidden" });
  });

  test("removing and restoring a requirement or a link moves scope and score at once", async () => {
    const acme2 = requirementIds[2] ?? "";
    const acme11 = requirementIds[1] ?? "";

    const claims = async () =>
      (
        await rows<{ scf_id: string }>(
          `SELECT c.scf_id FROM trust_claim t JOIN control c ON c.id = t.control_id
            WHERE t.workspace_id = $1 AND t.framework_id = $2 ORDER BY c.scf_id`,
          [customId],
        )
      ).map((row) => row.scf_id);

    const weakest = async () =>
      (await ok(reads.frameworkScore(asOwner, customId))).weakest.map((row) => row.code);

    const frameworksOf = async (code: string) =>
      (await ok(reads.control(asOwner, code))).requirements.map((row) => row.code);

    expect(await claims()).toEqual(["BADGE-1", "HRS-05"]);
    expect(await weakest()).toEqual(["ACME-2"]);
    expect(await frameworksOf("HRS-05")).toEqual(["ACME-2"]);

    await ok(structure.removeRequirement(asOwner, acme2));

    expect(await control("HRS-05")).toMatchObject({ in_scope: false });
    expect(await score(customId)).toEqual({ percent: 100, met: 1, scored: 1 });
    expect(await weakest()).toEqual([]);
    expect(await frameworksOf("HRS-05")).toEqual([]);

    // The trust claims follow `framework.changed` through the hub.
    await drain();
    expect(await claims()).toEqual(["BADGE-1"]);

    // A removed requirement is listed only when asked for.
    expect(
      (await ok(reads.requirements(asOwner, { framework: customId }))).requirements,
    ).toHaveLength(2);
    expect(
      (await ok(reads.requirements(asOwner, { framework: customId, includeRemoved: true })))
        .requirements[2],
    ).toMatchObject({ code: "ACME-2", removed: true, mapped: false, scored: false, links: [] });

    await ok(structure.restoreRequirement(asOwner, acme2));

    expect(await control("HRS-05")).toMatchObject({ in_scope: true });
    expect(await score(customId)).toEqual({ percent: 38, met: 1, scored: 2 });
    expect(await frameworksOf("HRS-05")).toEqual(["ACME-2"]);

    await drain();
    expect(await claims()).toEqual(["BADGE-1", "HRS-05"]);

    await ok(structure.unlinkControl(asOwner, acme11, badgeId));

    // The badge control leaves scope; ACME-1.1 has no live link, and ACME-1 none either.
    expect(await control("BADGE-1")).toMatchObject({ in_scope: false });
    expect(await score(customId)).toEqual({ percent: 0, met: 0, scored: 1 });

    // Linking it again brings the link back.
    await ok(structure.linkControls(asOwner, acme11, [{ control: badgeId, strength: 8 }]));

    expect(await control("BADGE-1")).toMatchObject({ in_scope: true });
    expect(
      await rows(
        "SELECT strength, removed_at FROM requirement_control WHERE workspace_id = $1 AND control_id = $2",
        [badgeId],
      ),
    ).toEqual([{ strength: 8, removed_at: null }]);
    expect(await score(customId)).toEqual({ percent: 38, met: 1, scored: 2 });

    await drain();
  });

  test("an archived custom framework is restored through adopt by its key", async () => {
    await ok(compliance.archive(asOwner, customId));

    expect(await control("BADGE-1")).toMatchObject({ in_scope: true });

    await drain();

    expect(await control("BADGE-1")).toMatchObject({ in_scope: false });
    expect(
      await fails(structure.addRequirements(asOwner, customId, [{ code: "ACME-3" }])),
    ).toMatchObject({ _tag: "Invalid" });

    expect((await ok(compliance.adopt(asOwner, { key: customKey }))).id).toBe(customId);
    await drain();

    expect(await control("BADGE-1")).toMatchObject({ in_scope: true });
    expect(await fails(compliance.adopt(asOwner, { key: customKey }))).toMatchObject({
      _tag: "AlreadyAdopted",
    });
  });

  test("catalog edits survive archive, restore and adopting another framework", async () => {
    const soc2 = (await ok(compliance.adopt(asOwner, { key: "soc2" }))).id;

    const requirement = async (code: string) =>
      (
        await rows<{
          id: string;
          name: string | null;
          removed_at: Date | null;
          edited_at: Date | null;
        }>(
          "SELECT id, name, removed_at, edited_at FROM requirement WHERE workspace_id = $1 AND framework_id = $2 AND code = $3",
          [soc2, code],
        )
      )[0];

    const cc61 = (await requirement("CC6.1"))?.id ?? "";
    const cc92 = (await requirement("CC9.2"))?.id ?? "";
    const gov02 = (await control("GOV-02"))?.id ?? "";
    const iac02 = (await control("IAC-02"))?.id ?? "";
    const hrs05 = (await control("HRS-05"))?.id ?? "";

    await ok(structure.updateRequirement(asOwner, cc61, { name: "Logical access, our way" }));
    await ok(structure.unlinkControl(asOwner, cc61, gov02));
    await ok(structure.removeRequirement(asOwner, cc92));
    await ok(structure.updateControlDefinition(asOwner, iac02, { weight: 3 }));

    expect(
      await fails(structure.updateControlDefinition(asOwner, iac02, { code: "ACME-IAC" })),
    ).toMatchObject({ _tag: "Invalid" });

    const govItem = (
      await rows<{ id: string }>(
        "SELECT id FROM evidence WHERE workspace_id = $1 AND code = 'E-GOV-01.16'",
      )
    )[0]?.id;

    const hrsItem = (
      await rows<{ id: string }>(
        "SELECT id FROM evidence WHERE workspace_id = $1 AND code = 'E-HRS-17'",
      )
    )[0]?.id;

    await ok(structure.updateEvidenceItem(asOwner, govItem ?? "", { name: "Our governance pack" }));
    await ok(structure.unlinkEvidence(asOwner, hrsItem ?? "", hrs05));
    await drain();

    const expectEdits = async () => {
      expect(await requirement("CC6.1")).toMatchObject({ name: "Logical access, our way" });
      expect((await requirement("CC9.2"))?.removed_at).not.toBeNull();
      expect(
        await rows(
          "SELECT removed_at IS NOT NULL AS removed FROM requirement_control WHERE requirement_id = $2 AND control_id = $3 AND workspace_id = $1",
          [cc61, gov02],
        ),
      ).toEqual([{ removed: true }]);
      expect(
        await rows("SELECT weight FROM control WHERE workspace_id = $1 AND id = $2", [iac02]),
      ).toEqual([{ weight: 3 }]);
      expect(
        await rows("SELECT name FROM evidence WHERE workspace_id = $1 AND code = 'E-GOV-01.16'"),
      ).toEqual([{ name: "Our governance pack" }]);
      expect(
        await rows(
          "SELECT 1 FROM evidence_control WHERE workspace_id = $1 AND evidence_id = $2 AND control_id = $3",
          [hrsItem, hrs05],
        ),
      ).toEqual([]);
      expect((await requirement("CC9.2"))?.removed_at).not.toBeNull();
    };

    await expectEdits();

    const before = await score(soc2);

    await ok(compliance.archive(asOwner, soc2));
    await ok(compliance.adopt(asOwner, { key: "soc2" }));
    await expectEdits();
    expect(await score(soc2)).toEqual(before);

    await ok(compliance.adopt(asOwner, { key: "hipaa-security" }));
    await expectEdits();
    await drain();

    // CC9.2 is removed and the rest are scored as before.
    expect(before.scored).toBe(3);
  });

  test("a task ties to a framework or a requirement of the workspace", async () => {
    const acme2 = requirementIds[2] ?? "";
    const id = createId(ID_PREFIXES.task);

    await ok(
      tasks.create(asOwner, { id, title: "Write the onboarding standard", requirement_id: acme2 }),
    );

    const listed = (await ok(reads.tasks(asOwner, {}))).tasks.find((task) => task.id === id);

    expect(listed).toMatchObject({ framework_id: customId, requirement_id: acme2 });

    const soc2 = (
      await rows<{ id: string }>(
        "SELECT id FROM framework WHERE workspace_id = $1 AND key = 'soc2'",
      )
    )[0]?.id;

    expect(
      await fails(
        tasks.create(asOwner, {
          id: createId(ID_PREFIXES.task),
          title: "Mismatched",
          framework_id: soc2,
          requirement_id: acme2,
        }),
      ),
    ).toMatchObject({ _tag: "Invalid" });

    // Moving it to another framework drops the requirement; null unties both.
    await ok(tasks.update(asOwner, id, { framework_id: soc2 }));
    expect(
      await rows(
        "SELECT framework_id, requirement_id FROM task WHERE workspace_id = $1 AND id = $2",
        [id],
      ),
    ).toEqual([{ framework_id: soc2, requirement_id: null }]);

    await ok(tasks.update(asOwner, id, { framework_id: null }));
    expect(
      await rows(
        "SELECT framework_id, requirement_id FROM task WHERE workspace_id = $1 AND id = $2",
        [id],
      ),
    ).toEqual([{ framework_id: null, requirement_id: null }]);
  });

  const parentCodes = async (frameworkId: string) =>
    Object.fromEntries(
      (
        await rows<{ code: string; parent_code: string | null }>(
          "SELECT code, parent_code FROM requirement WHERE workspace_id = $1 AND framework_id = $2",
          [frameworkId],
        )
      ).map((row) => [row.code, row.parent_code]),
    );

  test("a new code carries the requirements under it, and the score stays", async () => {
    const acme1 = requirementIds[0] ?? "";

    await ok(structure.linkControls(asOwner, acme1, [{ control: "GOV-02" }]));

    const scoredOf = async () =>
      (await ok(reads.requirements(asOwner, { framework: customId }))).requirements.map((row) => [
        row.code,
        row.mapped,
        row.scored,
      ]);

    // ACME-1 has a link now, but ACME-1.1 hangs under it, so only the child counts.
    expect((await scoredOf()).slice(0, 2)).toEqual([
      ["ACME-1", true, false],
      ["ACME-1.1", true, true],
    ]);

    const before = await score(customId);

    await ok(structure.updateRequirement(asOwner, acme1, { code: "ACME-A" }));

    expect((await scoredOf()).slice(0, 2)).toEqual([
      ["ACME-A", true, false],
      ["ACME-1.1", true, true],
    ]);
    expect(await parentCodes(customId)).toMatchObject({ "ACME-A": null, "ACME-1.1": "ACME-A" });
    expect(await score(customId)).toEqual(before);

    // A new requirement with the old code takes no children.
    await ok(structure.addRequirements(asOwner, customId, [{ code: "ACME-1" }]));
    expect(await parentCodes(customId)).toMatchObject({ "ACME-1": null, "ACME-1.1": "ACME-A" });
    expect(await score(customId)).toEqual(before);

    await drain();
  });

  test("SOC 2 scores a recoded criterion and a custom requirement, through restore", async () => {
    const soc2 = (
      await rows<{ id: string }>(
        "SELECT id FROM framework WHERE workspace_id = $1 AND key = 'soc2'",
      )
    )[0]?.id;

    const cc61 = (
      await rows<{ id: string }>(
        "SELECT id FROM requirement WHERE workspace_id = $1 AND framework_id = $2 AND code = 'CC6.1'",
        [soc2],
      )
    )[0]?.id;

    expect(await parentCodes(soc2 ?? "")).toMatchObject({ "CC6.1-POF1": "CC6.1" });

    const before = await score(soc2 ?? "");

    expect(before.scored).toBe(3);

    // The code says nothing about a trust services category, but CC6.1 still counts.
    await ok(structure.updateRequirement(asOwner, cc61 ?? "", { code: "Logical access" }));

    expect(await parentCodes(soc2 ?? "")).toMatchObject({
      "Logical access": null,
      "CC6.1-POF1": "Logical access",
    });
    expect(await score(soc2 ?? "")).toEqual(before);

    // A custom requirement counts when mapped, even with a code that starts like a privacy one.
    await ok(
      structure.addRequirements(asOwner, soc2 ?? "", [
        { code: "PHYS-1", name: "Badges", controls: [{ control: "IAC-02" }] },
      ]),
    );

    const after = await score(soc2 ?? "");

    expect(after.scored).toBe(4);

    await ok(compliance.archive(asOwner, soc2 ?? ""));
    await ok(compliance.adopt(asOwner, { key: "soc2" }));

    expect(await parentCodes(soc2 ?? "")).toMatchObject({
      "Logical access": null,
      "CC6.1-POF1": "Logical access",
      "PHYS-1": null,
    });
    expect(await score(soc2 ?? "")).toEqual(after);

    await drain();
  });

  test("two link writes to one requirement at once leave it mapped by what they committed", async () => {
    const created = await ok(
      structure.createFramework(asOwner, {
        name: "Network Standard",
        requirements: [{ code: "NW-1", name: "Network access", controls: [{ control: "HRS-05" }] }],
      }),
    );

    const nw1 = created.requirement_ids[0] ?? "";
    const hrs05 = (await control("HRS-05"))?.id ?? "";

    // One write links IAC-02 while the other unlinks HRS-05; neither sees the other's link.
    await race(
      "framework.changed",
      racing.structure.linkControls(asOwner, nw1, [{ control: "IAC-02" }]),
      racing.structure.unlinkControl(asOwner, nw1, hrs05),
    );

    const listed = (await ok(reads.requirements(asOwner, { framework: created.id }))).requirements;

    expect(
      listed.map((row) => [row.code, row.mapped, row.scored, row.links.map((link) => link.code)]),
    ).toEqual([["NW-1", true, true, ["IAC-02"]]]);

    await drain();
  });

  test("custom controls and evidence items made at once take their own codes", async () => {
    const [one, two] = await race(
      "control.updated",
      racing.structure.createControl(asOwner, { name: "Door audit", description: "Doors." }),
      racing.structure.createControl(asOwner, { name: "Camera audit", description: "Cameras." }),
    );

    expect(one.code).not.toBe(two.code);

    const [first, second] = await race(
      "control.updated",
      racing.structure.addEvidenceItem(asOwner, {
        control_ids: [one.id],
        name: "Door log",
        frequency: "quarterly",
      }),
      racing.structure.addEvidenceItem(asOwner, {
        control_ids: [two.id],
        name: "Camera log",
        frequency: "quarterly",
      }),
    );

    expect([first.code, second.code].toSorted()).toEqual(["E-CUSTOM-C2", "E-CUSTOM-C3"]);

    await drain();
  });
});
