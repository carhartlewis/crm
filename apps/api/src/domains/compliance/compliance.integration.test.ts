import { afterAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import { createMemoryKv } from "@comp/core/kv";
import { utcDay } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { materializePlan, retiredPresetByKey } from "@comp/workflows/presets";
import { Effect } from "effect";
import { Pool, type QueryResultRow } from "pg";
import { LEASE_MS } from "../hub/core/rules.ts";
import { pgHubStore } from "../hub/hub-store-pg.ts";
import { OPEN_TASK_ITEMS } from "../hub/task-items-sql.ts";
import type { DeliveryKey } from "../hub/hub-store.ts";
import { LISTENERS } from "../hub/listeners/index.ts";
import { hubWriters } from "../hub/writers/index.ts";
import { vendorServices } from "../vendors/testing.ts";
import { ensureVendorLogo } from "../vendors/vendor-logos.ts";
import { pgVendorLogoStore } from "../vendors/vendor-logos-store-pg.ts";
import { pgWorkflowStore } from "../workflows/workflow-store-pg.ts";
import type { ComplianceDeps } from "./context-pg.ts";
import { createMemoryComplianceFiles } from "./files-adapter.ts";
import { dropFixtures, seedCatalog, seedWorkspace } from "./fixtures-pg.ts";
import { pgComplianceReadsStore } from "./compliance-reads-store-pg.ts";
import { complianceServices } from "./testing.ts";
import { holdOutbox, makeTestHub } from "../hub/testing.ts";

/**
 * The phase 1 domain on local Postgres (spec 13, 14): the API services write in one transaction
 * with their events, and the real hub runs the phase 1 listeners and writers over them. It runs
 * only when the database has the compliance tables; otherwise it skips. Point
 * COMPLIANCE_TEST_DATABASE_URL (or HUB_TEST_DATABASE_URL) at a local database with this branch's
 * migrations.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.framework') IS NOT NULL AND to_regclass('public.hub_delivery') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no compliance tables");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

// The suites that dispatch take turns on the shared outbox (`holdOutbox`).
const releaseOutbox = await holdOutbox(infra ? DATABASE_URL : null);

afterAll(releaseOutbox);

const DAY_MS = 86_400_000;

const ok = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const fails = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

// The suite body runs even when it is skipped, so the client exists only with a pool.
const infraDb = infra ? createDb(infra) : null;

describe.skipIf(!infra)("the phase 1 domain on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const releaseId = `fixture-${run}`;
  const workspaceId = `ws_fixture_${run}`;

  const owner = {
    userId: `user_owner_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-${run}@fixture.example`,
  };

  const member = {
    userId: `user_member_${run}`,
    role: "member" as const,
    name: "Max Member",
    email: `max-${run}@fixture.example`,
  };

  const asOwner = { userId: owner.userId, activeWorkspaceId: workspaceId };
  const asMember = { userId: member.userId, activeWorkspaceId: workspaceId };

  let offset = 0;
  const delivers: DeliveryKey[] = [];
  const logs: string[] = [];

  const store = pgHubStore(pool, db, () => createId(ID_PREFIXES.hub_delivery));

  const hub = makeTestHub({
    store,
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
    now: () => Date.now() + offset,
    log: (message) => {
      logs.push(message);
    },
  });

  const deps: ComplianceDeps = {
    db,
    hub: { record: hub.recordIn, wake: () => {} },
    files: createMemoryComplianceFiles(),
    now: () => new Date(Date.now() + offset),
    newId: (prefix) => createId(prefix),
  };

  // The services' time follows `deps.now`, so `offset` moves it.
  const { compliance, controls, evidence, tasks, people, policies, risks } =
    complianceServices(deps);

  const { vendors } = vendorServices(deps);

  /** Dispatch and deliver until the workspace's events are all handled. */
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

    // Only this hub's listeners: another suite's test listeners may hold rows here too.
    const open = await pool.query(
      `SELECT listener, status, error FROM hub_delivery
        WHERE workspace_id = $1 AND status <> 'done' AND listener = ANY($2)`,
      [workspaceId, LISTENERS.map((listener) => listener.id)],
    );

    expect({ open: open.rows, logs: logs.splice(0) }).toEqual({ open: [], logs: [] });
  }

  const rows = async <T extends object>(sql: string, params: readonly unknown[] = []) =>
    (await pool.query<T & QueryResultRow>(sql, [workspaceId, ...params])).rows;

  const control = async (scfId: string) =>
    (
      await rows<{
        id: string;
        state: string;
        in_scope: boolean;
        evidence_status: string;
        accepted_until: Date | null;
        open_signals: number;
      }>(
        `SELECT id, state, in_scope, evidence_status, accepted_until, open_signals FROM control
          WHERE workspace_id = $1 AND scf_id = $2`,
        [scfId],
      )
    )[0];

  const signal = async (sourceKind: string, scfId: string, sourceId: string | null = null) =>
    (
      await rows<{ id: string; outcome: string; source_version: string }>(
        `SELECT id, outcome, source_version FROM control_signal
          WHERE workspace_id = $1 AND source_kind = $2 AND scf_control_id = $3 AND ($4::text IS NULL OR source_id = $4)`,
        [sourceKind, scfId, sourceId],
      )
    )[0];

  // The open records of the hub's tasks (ADR 0059): a closed record has no row.
  const hubTasks = async (prefix: string) =>
    rows<{ id: string; status: string; assignee_user_id: string | null; title: string }>(
      `SELECT id, status, assignee_user_id, title FROM ${OPEN_TASK_ITEMS} task
        WHERE workspace_id = $1 AND starts_with(subject_ref, $2) ORDER BY created_at, subject_ref`,
      [prefix],
    );

  /** The hub task of a kind, open or closed. */
  const kindTask = async (key: string) =>
    (
      await rows<{
        id: string;
        status: string;
        title: string;
        assignee_user_id: string | null;
        items: readonly { ref: string; assignee_user_id: string | null }[];
      }>(
        `SELECT id, status, title, assignee_user_id, items FROM task
          WHERE workspace_id = $1 AND subject_ref = $2`,
        [`kind:${key}`],
      )
    )[0];

  const proofs = async (code: string) =>
    rows<{ origin_kind: string; revoked_at: Date | null; origin_key: string }>(
      `SELECT p.origin_kind, p.revoked_at, p.origin_key FROM evidence_proof p
         JOIN evidence e ON e.id = p.evidence_id
        WHERE p.workspace_id = $1 AND e.code = $2 ORDER BY p.created_at`,
      [code],
    );

  const events = async (type: string) =>
    rows<{ subject_id: string; payload: Record<string, string> }>(
      "SELECT subject_id, payload FROM workflow_event WHERE workspace_id = $1 AND type = $2 ORDER BY occurred_at",
      [type],
    );

  const eventIds = async (type: string, subjectId: string) =>
    (
      await rows<{ id: string }>(
        "SELECT id FROM workflow_event WHERE workspace_id = $1 AND type = $2 AND subject_id = $3 ORDER BY occurred_at",
        [type, subjectId],
      )
    ).map((row) => row.id);

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId,
      userIds: [owner.userId, member.userId],
    });
    await pool.end();
  });

  const count = async () =>
    (
      await rows<{ proofs: number; signals: number; tasks: number }>(
        `SELECT (SELECT count(*)::int FROM evidence_proof WHERE workspace_id = $1) AS proofs,
                (SELECT count(*)::int FROM control_signal WHERE workspace_id = $1) AS signals,
                (SELECT count(*)::int FROM task WHERE workspace_id = $1) AS tasks`,
      )
    )[0];

  const reconcileAll = async () => {
    for (const listener of LISTENERS) {
      // oxlint-disable-next-line no-await-in-loop -- one listener after another.
      await hub.reconcile(listener.id, workspaceId, false);
    }

    await drain();
  };

  let frameworkId = "";

  test("an owner adopts SOC 2: requirements, controls, links and evidence in one write", async () => {
    await seedCatalog(pool, releaseId);
    await seedWorkspace(pool, workspaceId, [owner, member]);

    expect(await fails(compliance.adopt(asMember, { key: "soc2" }))).toMatchObject({
      _tag: "Forbidden",
    });

    const adopted = await ok(compliance.adopt(asOwner, { key: "soc2" }));

    frameworkId = adopted.id;
    expect(adopted.txid).toBeGreaterThan(0);

    const requirements = await rows<{
      code: string;
      scored: boolean;
      mapped: boolean;
      parent_code: string | null;
    }>(
      "SELECT code, scored, mapped, parent_code FROM requirement WHERE workspace_id = $1 ORDER BY sort",
    );

    expect(requirements.filter((row) => row.scored).map((row) => row.code)).toEqual([
      "CC1.4",
      "CC3.2",
      "CC6.1",
      "CC9.2",
    ]);
    expect(requirements.find((row) => row.code === "CC6.1-POF1")?.parent_code).toBe("CC6.1");
    expect(requirements.find((row) => row.code === "CC9.9")?.mapped).toBe(false);

    expect((await rows("SELECT 1 FROM control WHERE workspace_id = $1")).length).toBe(14);
    expect((await rows("SELECT 1 FROM requirement_control WHERE workspace_id = $1")).length).toBe(
      16,
    );

    const items = await rows<{ code: string; frequency: string }>(
      "SELECT code, frequency FROM evidence WHERE workspace_id = $1 ORDER BY code",
    );

    expect(items.map((item) => item.code)).toContain("ATT-IAC-02");
    expect(items.find((item) => item.code === "E-GOV-01.16")?.frequency).toBe("quarterly");
    expect(items.find((item) => item.code === "E-HRS-19")?.frequency).toBe("yearly");

    expect(
      await rows(
        "SELECT template_key FROM policy WHERE workspace_id = $1 AND template_key = 'access-control'",
      ),
    ).toHaveLength(1);
    expect(
      await rows(
        "SELECT rc.control_id FROM risk r JOIN risk_control rc ON rc.risk_id = r.id WHERE r.workspace_id = $1 AND r.source_kind = 'framework' AND r.scf_risk_id = 'R-AC-1'",
      ),
    ).toHaveLength(1);
    expect(await fails(compliance.adopt(asOwner, { key: "soc2" }))).toMatchObject({
      _tag: "AlreadyAdopted",
    });
    expect((await events("framework.adopted")).length).toBe(1);
  });

  test("the hub puts adopted controls in scope and writes the day's score", async () => {
    await drain();

    expect(await control("IAC-02")).toMatchObject({ in_scope: true, state: "incomplete" });

    // Today's row only: another suite's clock pass may close yesterday for this workspace too.
    const days = await rows<{ percent: number | null; met: number; scored: number }>(
      "SELECT percent, met, scored FROM framework_score_day WHERE workspace_id = $1 AND day = $2",
      [utcDay(new Date(Date.now() + offset))],
    );

    expect(days).toEqual([{ percent: 0, met: 0, scored: 4 }]);
  });

  test("a control marked implemented with a proof passes, and its state change starts a workflow run", async () => {
    // A member's workflow that runs on every control state change (spec 13, phase 1 exit).
    const preset = retiredPresetByKey("research-company");

    if (!preset) throw new Error("research-company preset");

    const watcher = {
      ...preset,
      key: `test-control-watch-${run}`,
      definition: {
        ...preset.definition,
        triggers: [
          { type: "event" as const, event: "control.state_changed" as const, enabled: true },
        ],
      },
    };

    const workflows = pgWorkflowStore(pool, createMemoryKv(), () =>
      createId(ID_PREFIXES.workflow_event),
    );

    await Effect.runPromise(
      workflows.materialize(
        materializePlan(watcher, workspaceId, {
          newId: (kind) =>
            createId(
              kind === "workflow"
                ? ID_PREFIXES.workflow
                : kind === "workflowVersion"
                  ? ID_PREFIXES.workflow_version
                  : ID_PREFIXES.workflow_trigger,
            ),
          now: new Date(),
        }),
      ),
    );

    const iac = await control("IAC-02");

    const item = (
      await rows<{ id: string }>(
        "SELECT id FROM evidence WHERE workspace_id = $1 AND code = 'ATT-IAC-02'",
      )
    )[0];

    await ok(
      controls.updateControl(asMember, iac?.id ?? "", {
        status: "implemented",
        owner_user_id: member.userId,
      }),
    );
    await ok(
      evidence.addProof(asMember, item?.id ?? "", {
        id: createId(ID_PREFIXES.evidence_proof),
        summary: "Every account has a named owner.",
      }),
    );
    await drain();

    expect(await control("IAC-02")).toMatchObject({ state: "passing", evidence_status: "current" });

    const changes = (await events("control.state_changed")).filter(
      (event) => event.subject_id === iac?.id,
    );

    expect(changes.map((event) => event.payload)).toEqual([{ from: "incomplete", to: "passing" }]);

    // The engine is off here, so the run waits `queued` for it; it names the event that started it.
    const started = await rows<{ status: string; event_id: string }>(
      "SELECT status, event_id FROM workflow_run WHERE workspace_id = $1",
    );

    expect(started).toEqual([
      {
        status: "queued",
        event_id: (await eventIds("control.state_changed", iac?.id ?? ""))[0] ?? "",
      },
    ]);

    await pool.query("UPDATE workflow_run SET status = 'canceled' WHERE workspace_id = $1", [
      workspaceId,
    ]);
    await pool.query("UPDATE workflow SET status = 'archived' WHERE workspace_id = $1", [
      workspaceId,
    ]);
  });

  test("a person without a background check gets one task; a recorded check closes it and proves HRS-05", async () => {
    const personId = createId(ID_PREFIXES.person);

    await ok(
      people.create(asMember, { id: personId, name: "Pat Person", email: "PAT@fixture.example" }),
    );
    await drain();

    expect(await signal("workforce", "HRS-05")).toMatchObject({ outcome: "fail" });

    const opened = await hubTasks(`person_check:${personId}:background_check`);

    expect(opened).toEqual([
      expect.objectContaining({ status: "open", assignee_user_id: owner.userId }),
    ]);

    await ok(
      people.recordCheck(asMember, personId, {
        id: createId(ID_PREFIXES.person_check),
        kind: "background_check",
        status: "passed",
      }),
    );
    await drain();

    expect(await signal("workforce", "HRS-05")).toMatchObject({ outcome: "pass" });
    expect(await hubTasks(`person_check:${personId}:background_check`)).toEqual([]);

    const proved = await proofs("E-HRS-17");

    expect(proved).toEqual([expect.objectContaining({ origin_kind: "signal", revoked_at: null })]);
    // The acknowledgement item is a different item; one source never proves unrelated items.
    expect(await proofs("E-HRS-18")).toEqual([]);
  });

  test("Mark as left opens one departure task and closes the person's other checks", async () => {
    const personId = createId(ID_PREFIXES.person);

    await ok(
      people.create(asMember, { id: personId, name: "Lee Leaver", email: `lee-${run}@x.example` }),
    );
    await drain();

    expect(await hubTasks(`person_check:${personId}:background_check`)).toEqual([
      expect.objectContaining({ status: "open" }),
    ]);

    await ok(people.update(asMember, personId, { status: "leaving" }));
    await drain();

    expect(await hubTasks(`person_check:${personId}:departure`)).toEqual([
      expect.objectContaining({ status: "open", assignee_user_id: owner.userId }),
    ]);
    expect(await hubTasks(`person_check:${personId}:background_check`)).toEqual([]);

    await ok(
      people.recordCheck(asMember, personId, {
        id: createId(ID_PREFIXES.person_check),
        kind: "departure",
        status: "passed",
      }),
    );
    await drain();

    expect(await hubTasks(`person_check:${personId}:departure`)).toEqual([]);
  });

  test("one task per kind of work: records come and go as items, and the last one closes it", async () => {
    const ids = [createId(ID_PREFIXES.person), createId(ID_PREFIXES.person)];

    for (const [index, id] of ids.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one person after another.
      await ok(
        people.create(asMember, {
          id,
          name: `Kind ${index}`,
          email: `kind-${index}-${run}@x.example`,
        }),
      );
    }

    await drain();

    const task = await kindTask("person_check:background_check");

    expect(task).toMatchObject({ status: "open", title: "Run background checks" });
    expect(task?.items.map((item) => item.ref)).toEqual(
      expect.arrayContaining(ids.map((id) => `person_check:${id}:background_check`)),
    );
    // No task per record (ADR 0059).
    expect(
      await rows(
        "SELECT id FROM task WHERE workspace_id = $1 AND starts_with(subject_ref, 'person_check:') AND status = 'open'",
      ),
    ).toEqual([]);
    // It opened earlier in this suite too, and every reopen records one `task.created`.
    expect((await events("task.created")).some((event) => event.subject_id === task?.id)).toBe(
      true,
    );

    // Its due date comes from its records; reassigning it reassigns its records.
    expect(
      await fails(tasks.update(asOwner, task?.id ?? "", { due_at: new Date().toISOString() })),
    ).toMatchObject({ _tag: "Forbidden" });

    await ok(tasks.update(asOwner, task?.id ?? "", { assignee_user_id: member.userId }));

    expect(
      new Set(
        (await kindTask("person_check:background_check"))?.items.map(
          (item) => item.assignee_user_id,
        ),
      ),
    ).toEqual(new Set([member.userId]));

    // Every open background check of the workspace, these two and any member's, closes it.
    const open = await hubTasks("person_check:");

    for (const ref of (await kindTask("person_check:background_check"))?.items ?? []) {
      // oxlint-disable-next-line no-await-in-loop -- one person after another.
      await ok(
        people.recordCheck(asMember, ref.ref.split(":")[1] ?? "", {
          id: createId(ID_PREFIXES.person_check),
          kind: "background_check",
          status: "passed",
        }),
      );
    }

    await drain();

    expect(open.length).toBeGreaterThan(0);
    expect(await kindTask("person_check:background_check")).toMatchObject({
      id: task?.id,
      status: "done",
      items: [],
    });
    expect((await events("task.completed")).some((event) => event.subject_id === task?.id)).toBe(
      true,
    );
  });

  test("a hub task refuses completion; a member task completes", async () => {
    const [hubTask] = await hubTasks("person_check:");

    expect(await fails(tasks.update(asOwner, hubTask?.id ?? "", { status: "done" }))).toMatchObject(
      {
        _tag: "Forbidden",
      },
    );

    const id = createId(ID_PREFIXES.task);

    await ok(tasks.create(asMember, { id, title: "Collect the laptop inventory" }));
    await ok(tasks.update(asMember, id, { status: "done" }));
    await drain();

    expect((await events("task.completed")).some((event) => event.subject_id === id)).toBe(true);
  });

  test("a risk acceptance sets accepted_until; the clock opens its task and expires it", async () => {
    const iac = await control("IAC-02");
    const riskId = createId(ID_PREFIXES.risk);
    const acceptanceId = createId(ID_PREFIXES.risk_acceptance);
    const expiresAt = new Date(Date.now() + 20 * DAY_MS);

    await ok(
      risks.create(asMember, {
        id: riskId,
        title: "Shared admin account",
        treatment: "mitigate",
        review_due_at: new Date(Date.now() + 60 * DAY_MS).toISOString(),
        control_ids: [iac?.id ?? ""],
      }),
    );

    expect(
      await fails(
        risks.accept(asMember, riskId, {
          id: acceptanceId,
          residual_likelihood: 2,
          residual_impact: 2,
          expires_at: expiresAt.toISOString(),
        }),
      ),
    ).toMatchObject({ _tag: "Forbidden" });

    await ok(
      risks.accept(asOwner, riskId, {
        id: acceptanceId,
        residual_likelihood: 2,
        residual_impact: 2,
        expires_at: expiresAt.toISOString(),
      }),
    );
    await drain();

    expect((await control("IAC-02"))?.accepted_until?.getTime()).toBe(expiresAt.getTime());
    expect(await signal("risk_acceptance", "GOV-04.2")).toMatchObject({ outcome: "pass" });
    expect(await proofs("E-GOV-06")).toEqual([expect.objectContaining({ revoked_at: null })]);

    // 14 days before the expiry: the owner of the risk gets a review task.
    offset = expiresAt.getTime() - 14 * DAY_MS + 60_000 - Date.now();
    await hub.clock();
    await drain();

    expect(await hubTasks(`risk_acceptance:${riskId}`)).toEqual([
      expect.objectContaining({ status: "open", assignee_user_id: member.userId }),
    ]);

    // The expiry: the control loses its acceptance and the acceptance's proof goes.
    offset = expiresAt.getTime() + 60_000 - Date.now();
    await hub.clock();
    await drain();

    expect((await control("IAC-02"))?.accepted_until).toBeNull();
    expect(await signal("risk_acceptance", "GOV-04.2")).toMatchObject({ outcome: "void" });
    expect((await proofs("E-GOV-06"))[0]?.revoked_at).not.toBeNull();

    // The daily reconcile keeps the review open: it is overdue, not done (8.4.1).
    await hub.reconcile("tasks", workspaceId, false);
    await drain();

    expect(await hubTasks(`risk_acceptance:${riskId}`)).toEqual([
      expect.objectContaining({ status: "open" }),
    ]);

    // A new acceptance that outlasts the notice ends it.
    await ok(
      risks.accept(asOwner, riskId, {
        id: createId(ID_PREFIXES.risk_acceptance),
        residual_likelihood: 2,
        residual_impact: 2,
        expires_at: new Date(Date.now() + offset + 90 * DAY_MS).toISOString(),
      }),
    );
    await drain();

    expect(await hubTasks(`risk_acceptance:${riskId}`)).toEqual([]);

    offset = 0;
  });

  test("the daily reconcile opens the tasks the clock missed in a gap of more than an hour", async () => {
    const evidenceId = createId(ID_PREFIXES.evidence);
    const riskId = createId(ID_PREFIXES.risk);

    await pool.query(
      `INSERT INTO evidence (id, workspace_id, code, name, frequency, owner_user_id)
       VALUES ($1, $2, 'E-GAP-01', 'Access review', 'yearly', $3)`,
      [evidenceId, workspaceId, owner.userId],
    );
    await pool.query(
      `INSERT INTO evidence_proof (id, workspace_id, evidence_id, origin_kind, origin_key, summary,
         collected_at, valid_until)
       VALUES ($1, $2, $3, 'member', $4, 'Last year', now() - interval '1 year',
         now() - interval '3 hours')`,
      [createId(ID_PREFIXES.evidence_proof), workspaceId, evidenceId, `member:${evidenceId}`],
    );

    await ok(
      risks.create(asMember, {
        id: riskId,
        title: "Vendor without a review",
        treatment: "accept",
        review_due_at: new Date(Date.now() + 60 * DAY_MS).toISOString(),
      }),
    );
    await ok(
      risks.accept(asOwner, riskId, {
        id: createId(ID_PREFIXES.risk_acceptance),
        residual_likelihood: 1,
        residual_impact: 1,
        expires_at: new Date(Date.now() + 30 * DAY_MS).toISOString(),
      }),
    );
    await drain();

    // The acceptance enters its notice while no clock runs: neither task is open yet.
    offset = 20 * DAY_MS;

    expect(await hubTasks(`evidence:${evidenceId}`)).toEqual([]);
    expect(await hubTasks(`risk_acceptance:${riskId}`)).toEqual([]);

    await hub.reconcile("tasks", workspaceId, false);
    await drain();

    offset = 0;

    expect(await hubTasks(`evidence:${evidenceId}`)).toEqual([
      expect.objectContaining({ status: "open", assignee_user_id: owner.userId }),
    ]);
    expect(await hubTasks(`risk_acceptance:${riskId}`)).toEqual([
      expect.objectContaining({ status: "open", assignee_user_id: member.userId }),
    ]);
  });

  test("policy working copies preserve version history and detect concurrent edits", async () => {
    const id = createId(ID_PREFIXES.policy);
    const base = createId(ID_PREFIXES.policy_version);
    await ok(policies.create(asOwner, { id, name: "Editor fixture" }));
    await ok(policies.draftVersion(asOwner, id, { id: base, body: "Original" }));
    await ok(policies.saveWorkingCopy(asOwner, id, base, { body: "Edited", revision: 0 }));
    expect(await ok(policies.workingCopy(asMember, id, base))).toEqual({
      body: "Edited",
      revision: 1,
    });
    expect((await ok(policies.getVersion(asOwner, id, base))).body).toBe("Original");
    expect(
      await fails(policies.saveWorkingCopy(asMember, id, base, { body: "Stale", revision: 0 })),
    ).toMatchObject({ _tag: "Invalid" });
  });

  test("a published policy proves the item its control link names", async () => {
    const gov = await control("GOV-02");
    const policyId = createId(ID_PREFIXES.policy);
    const versionId = createId(ID_PREFIXES.policy_version);

    await ok(policies.create(asMember, { id: policyId, name: "Access Control Policy" }));
    await ok(
      policies.update(asMember, policyId, {
        controls: [{ control_id: gov?.id ?? "", evidence_code: "E-GOV-01.16" }],
      }),
    );

    // The agent reads the item's name with its code, so it never names the item by its code.
    const [item] = await rows<{ name: string }>(
      "SELECT name FROM evidence WHERE workspace_id = $1 AND code = $2",
      ["E-GOV-01.16"],
    );

    expect((await ok(pgComplianceReadsStore(deps).policy(asMember, policyId))).controls).toEqual([
      {
        control_id: gov?.id ?? "",
        scf_id: "GOV-02",
        evidence_code: "E-GOV-01.16",
        evidence_name: item?.name ?? "",
      },
    ]);

    await ok(
      policies.draftVersion(asMember, policyId, { id: versionId, body: "# Access\n\nRules." }),
    );
    await drain();

    expect(await signal("policy", "GOV-02", policyId)).toMatchObject({ outcome: "fail" });

    expect(await fails(policies.publish(asMember, policyId, versionId))).toMatchObject({
      _tag: "Forbidden",
    });

    await ok(policies.publish(asOwner, policyId, versionId));
    await drain();

    expect(await signal("policy", "GOV-02", policyId)).toMatchObject({
      outcome: "pass",
      source_version: expect.stringContaining(`published:${versionId}`),
    });
    expect(await proofs("E-GOV-01.16")).toEqual([
      expect.objectContaining({ origin_kind: "signal", revoked_at: null }),
    ]);

    // The owner acknowledges it as a check on their own person, made for them.
    await ok(policies.acknowledge(asOwner, policyId));
    await drain();

    const acks = await rows<{ status: string; subject_id: string }>(
      `SELECT c.status, c.subject_id FROM person_check c JOIN person p ON p.id = c.person_id
        WHERE c.workspace_id = $1 AND p.user_id = $2 AND c.kind = 'policy_acknowledgement'`,
      [owner.userId],
    );

    expect(acks).toEqual([{ status: "passed", subject_id: versionId }]);
  });

  test("a new version keeps the signal passing, writes its proof and revokes the old one", async () => {
    const [policy] = await rows<{ id: string; published_version_id: string }>(
      "SELECT id, published_version_id FROM policy WHERE workspace_id = $1 AND published_version_id IS NOT NULL",
    );

    const before = await signal("policy", "GOV-02", policy?.id);
    const versionId = createId(ID_PREFIXES.policy_version);

    await ok(
      policies.draftVersion(asMember, policy?.id ?? "", {
        id: versionId,
        body: "# Access\n\nNew rules.",
      }),
    );
    await ok(policies.publish(asOwner, policy?.id ?? "", versionId));
    await drain();

    const after = await signal("policy", "GOV-02", policy?.id);

    expect(after).toMatchObject({ id: before?.id, outcome: "pass" });
    expect(after?.source_version).not.toBe(before?.source_version);

    const changes = (await events("control_signal.changed")).filter(
      (event) => event.subject_id === before?.id,
    );

    expect(changes.at(-1)?.payload).toMatchObject({ outcome: "pass", sourceKind: "policy" });

    const proved = await proofs("E-GOV-01.16");

    expect(proved.map((proof) => proof.revoked_at === null)).toEqual([false, true]);
    expect(proved[1]?.origin_key).toBe(`signal:${before?.id}:${after?.source_version}`);
  });

  test("unpublishing fails the signal; publishing the same version again keeps signatures", async () => {
    const [policy] = await rows<{ id: string; published_version_id: string }>(
      "SELECT id, published_version_id FROM policy WHERE workspace_id = $1 AND published_version_id IS NOT NULL",
    );

    const policyId = policy?.id ?? "";
    const versionId = policy?.published_version_id ?? "";

    await ok(policies.acknowledge(asOwner, policyId));

    expect(await fails(policies.unpublish(asMember, policyId))).toMatchObject({
      _tag: "Forbidden",
    });

    await ok(policies.unpublish(asOwner, policyId));
    await drain();

    expect(
      await rows<{ status: string; published_version_id: string | null }>(
        "SELECT status, published_version_id FROM policy WHERE workspace_id = $1 AND id = $2",
        [policyId],
      ),
    ).toEqual([{ status: "draft", published_version_id: null }]);
    expect(
      await rows<{ status: string }>(
        "SELECT status FROM policy_version WHERE workspace_id = $1 AND id = $2",
        [versionId],
      ),
    ).toEqual([{ status: "approved" }]);
    expect(await signal("policy", "GOV-02", policyId)).toMatchObject({ outcome: "fail" });
    expect(await events("policy.unpublished")).toEqual([
      expect.objectContaining({ subject_id: policyId, payload: { versionId } }),
    ]);
    expect(await fails(policies.acknowledge(asOwner, policyId))).toMatchObject({
      _tag: "Invalid",
    });

    // A second unpublish changes nothing.
    await ok(policies.unpublish(asOwner, policyId));
    expect(await events("policy.unpublished")).toHaveLength(1);

    await ok(policies.publish(asOwner, policyId, versionId));
    await drain();

    expect(await signal("policy", "GOV-02", policyId)).toMatchObject({ outcome: "pass" });
    expect(
      await rows<{ status: string }>(
        `SELECT c.status FROM person_check c JOIN person p ON p.id = c.person_id
          WHERE c.workspace_id = $1 AND p.user_id = $2 AND c.subject_id = $3`,
        [owner.userId, versionId],
      ),
    ).toEqual([{ status: "passed" }]);
  });

  test("the risk writer gives one risk per source when it runs twice", async () => {
    const iac = await control("IAC-02");
    const emitted: string[] = [];

    const ensure = () =>
      db.transaction((tx) =>
        Effect.runPromise(
          hubWriters(tx).risks.ensureForSource(
            {
              workspaceId,
              now: new Date(),
              emit: async (event) => {
                emitted.push(event.type);
              },
            },
            {
              sourceKind: "control_gap",
              sourceId: iac?.id ?? "",
              title: "IAC-02 is failing",
              description: null,
              scfRiskId: "R-AC-1",
              category: null,
              ownerUserId: member.userId,
              controlIds: [iac?.id ?? ""],
            },
          ),
        ),
      );

    const first = await ensure();
    const second = await ensure();

    expect(second).toEqual({ riskId: first.riskId, created: false });
    expect(emitted).toEqual(["risk.created"]);
    expect(
      await rows("SELECT source FROM risk_control WHERE workspace_id = $1 AND risk_id = $2", [
        first.riskId,
      ]),
    ).toEqual([{ source: "hub" }]);
  });

  test("a vendor in review fails its controls, and approval with a review date passes them", async () => {
    const vendorId = createId(ID_PREFIXES.vendor);

    await ok(
      vendors.create(asMember, { id: vendorId, name: "Okta", domain: "https://www.okta.com/" }),
    );
    await drain();

    expect(await signal("vendor", "TPM-15")).toMatchObject({ outcome: "fail" });
    expect(await hubTasks(`signal:vendor:${vendorId}`)).toEqual([
      expect.objectContaining({ status: "open", title: "Fix Okta" }),
    ]);

    await ok(
      vendors.update(asMember, vendorId, {
        status: "approved",
        review_due_at: new Date(Date.now() + 300 * DAY_MS).toISOString(),
      }),
    );
    await drain();

    expect(await signal("vendor", "TPM-15")).toMatchObject({ outcome: "pass" });
    expect(await hubTasks(`signal:vendor:${vendorId}`)).toEqual([]);

    const vendor = await rows<{ domain: string }>(
      "SELECT domain FROM vendor WHERE workspace_id = $1 AND id = $2",
      [vendorId],
    );

    expect(vendor).toEqual([{ domain: "okta.com" }]);
  });

  test("only owners and admins archive and restore a vendor, also through its status", async () => {
    const vendorId = createId(ID_PREFIXES.vendor);

    const status = async () =>
      (
        await rows<{ status: string }>(
          "SELECT status FROM vendor WHERE workspace_id = $1 AND id = $2",
          [vendorId],
        )
      )[0]?.status;

    await ok(vendors.create(asMember, { id: vendorId, name: "Archivable" }));

    expect(await fails(vendors.update(asMember, vendorId, { archived: true }))).toMatchObject({
      _tag: "Forbidden",
    });

    await ok(vendors.update(asOwner, vendorId, { archived: true }));

    expect(await status()).toBe("archived");
    expect(await fails(vendors.update(asMember, vendorId, { status: "in_review" }))).toMatchObject({
      _tag: "Invalid",
    });
    expect(await fails(vendors.update(asMember, vendorId, { archived: false }))).toMatchObject({
      _tag: "Forbidden",
    });
    expect(await status()).toBe("archived");

    await ok(vendors.update(asOwner, vendorId, { archived: false }));

    expect(await status()).toBe("in_review");
    await drain();
  });

  test("a vendor on the domain of a workspace custom connector links to it", async () => {
    const vendorId = createId(ID_PREFIXES.vendor);

    await pool.query(
      `INSERT INTO custom_connector (id, workspace_id, key, name, mcp_url, created_at)
       VALUES ($1, $2, 'acme-tools', 'Acme Tools', 'https://acme-${run}.example/mcp', now())`,
      [createId(ID_PREFIXES.custom_connector), workspaceId],
    );

    await ok(
      vendors.create(asMember, { id: vendorId, name: "Acme", domain: `acme-${run}.example` }),
    );

    expect(
      await rows<{ integration: string | null }>(
        "SELECT integration FROM vendor WHERE workspace_id = $1 AND id = $2",
        [vendorId],
      ),
    ).toEqual([{ integration: "acme-tools" }]);

    await ok(vendors.update(asMember, vendorId, { domain: `eu.acme-${run}.example` }));

    expect(
      await rows<{ integration: string | null }>(
        "SELECT integration FROM vendor WHERE workspace_id = $1 AND id = $2",
        [vendorId],
      ),
    ).toEqual([{ integration: null }]);
    await drain();
  });

  test("a vendor's domain copies its logo after the write, and a new domain copies a new one", async () => {
    const vendorId = createId(ID_PREFIXES.vendor);
    const copies: Promise<void>[] = [];

    const logos = {
      store: pgVendorLogoStore(deps.db),
      logo: (website: string) =>
        Effect.succeed(`https://blob.example/logos/${new URL(website).host}`),
    };

    // Each copy the service starts after a write is kept, so the test waits for it.
    const { vendors: withLogos } = vendorServices(deps, {
      ensure: (workspace, id) =>
        Effect.sync(() => {
          copies.push(Effect.runPromise(ensureVendorLogo(logos, workspace, id)));
        }),
      backfill: () => Effect.void,
    });

    const logoOf = async () =>
      (
        await rows<{ logo: string | null }>(
          "SELECT logo FROM vendor WHERE workspace_id = $1 AND id = $2",
          [vendorId],
        )
      )[0]?.logo;

    await ok(withLogos.create(asMember, { id: vendorId, name: "Slack", domain: "slack.com" }));
    await Promise.all(copies);

    expect(await logoOf()).toBe("https://blob.example/logos/slack.com");

    // A rename keeps the logo; a new domain replaces it.
    await ok(withLogos.update(asMember, vendorId, { name: "Slack Technologies" }));
    expect(copies).toHaveLength(1);

    await ok(withLogos.update(asMember, vendorId, { domain: "slack-gov.com" }));
    await Promise.all(copies);

    expect(await logoOf()).toBe("https://blob.example/logos/slack-gov.com");
    await drain();
  });

  test("a crash during a delivery loses nothing: the lease ends and the run again duplicates nothing", async () => {
    const personId = createId(ID_PREFIXES.person);

    await ok(
      people.create(asMember, {
        id: personId,
        name: "Cass Crash",
        email: `cass-${run}@fixture.example`,
      }),
    );
    await hub.dispatch();

    const keys = delivers.splice(0).filter((key) => key.workspaceId === workspaceId);

    expect(keys.map((key) => key.listener)).toContain("tasks");

    // A worker claims every delivery and dies before its apply transaction commits.
    const at = new Date(Date.now() + offset);

    for (const key of keys) {
      // oxlint-disable-next-line no-await-in-loop -- one claim after another.
      const claim = await Effect.runPromise(
        store.claimDeliveries(key, 50, at, new Date(at.getTime() + LEASE_MS)),
      );

      expect(claim.kind).toBe("claimed");
      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(await hub.deliver(key)).toBe("busy");
    }

    // The lease ends; repair hands the rows back, and they run once.
    offset = LEASE_MS + 60_000;
    expect((await hub.repair()).leases).toBeGreaterThanOrEqual(keys.length);
    await drain();

    const opened = await hubTasks(`person_check:${personId}:background_check`);

    expect(opened).toEqual([expect.objectContaining({ status: "open" })]);

    const after = await count();

    // The worst case: the writes landed but the done marks were lost. Every delivery runs again.
    await pool.query(
      `UPDATE hub_delivery SET status = 'pending', next_attempt_at = now() - interval '1 minute',
              leased_until = NULL
        WHERE workspace_id = $1 AND status = 'done'
          AND event_id IN (SELECT id FROM workflow_event WHERE workspace_id = $1 AND subject_id = $2)`,
      [workspaceId, personId],
    );

    for (const key of keys) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as the queue would.
      expect(await hub.deliver(key)).toBe("done");
    }

    await drain();

    expect(await count()).toEqual(after);
    expect(await hubTasks(`person_check:${personId}:background_check`)).toEqual(opened);

    offset = 0;
  });

  test("a second reconcile of every listener writes no second proof, signal or task", async () => {
    // The first pass may add what no event asked for yet, such as a member's person.
    await reconcileAll();

    const before = await count();

    await reconcileAll();

    expect(await count()).toEqual(before);
  });

  test("archive takes controls out of scope; adopting again restores the same row", async () => {
    expect(await fails(compliance.archive(asMember, frameworkId))).toMatchObject({
      _tag: "Forbidden",
    });

    await rows(
      "UPDATE policy SET name = 'Edited policy' WHERE workspace_id = $1 AND template_key = 'access-control'",
    );
    await rows(
      "UPDATE risk SET status = 'closed' WHERE workspace_id = $1 AND source_kind = 'framework'",
    );
    await ok(compliance.archive(asOwner, frameworkId));
    await drain();

    expect(await control("IAC-02")).toMatchObject({ in_scope: false });

    const restored = await ok(
      compliance.adopt(asOwner, { key: "soc2", profiles: ["availability"] }),
    );

    expect(restored.id).toBe(frameworkId);
    expect(
      await rows(
        "SELECT name FROM policy WHERE workspace_id = $1 AND template_key = 'access-control'",
      ),
    ).toEqual([{ name: "Edited policy" }]);
    expect(
      await rows("SELECT status FROM risk WHERE workspace_id = $1 AND source_kind = 'framework'"),
    ).toEqual([{ status: "closed" }]);
    await drain();

    expect(await control("IAC-02")).toMatchObject({ in_scope: true, state: "passing" });

    const scored = await rows<{ code: string }>(
      "SELECT code FROM requirement WHERE workspace_id = $1 AND scored ORDER BY sort",
    );

    expect(scored.map((row) => row.code)).toContain("A1.2");
    expect((await events("framework.adopted")).length).toBe(2);
    expect((await rows("SELECT 1 FROM framework WHERE workspace_id = $1")).length).toBe(1);
  });

  test("SOC 2's profiles change on the active row, which is never archived", async () => {
    const scoredCodes = async () =>
      (
        await rows<{ code: string }>(
          "SELECT code FROM requirement WHERE workspace_id = $1 AND scored ORDER BY sort",
        )
      ).map((row) => row.code);

    expect(await fails(compliance.updateProfiles(asMember, frameworkId, []))).toMatchObject({
      _tag: "Forbidden",
    });

    await ok(compliance.updateProfiles(asOwner, frameworkId, []));

    expect(await scoredCodes()).not.toContain("A1.2");

    await ok(compliance.updateProfiles(asOwner, frameworkId, ["availability"]));

    expect(await scoredCodes()).toContain("A1.2");
    expect(
      await rows("SELECT status, profiles, archived_at FROM framework WHERE workspace_id = $1"),
    ).toEqual([{ status: "active", profiles: ["security", "availability"], archived_at: null }]);
    expect((await events("framework.archived")).length).toBe(1);
  });

  test("an archived SOC 2's profiles are refused; adopting it again restores it", async () => {
    await ok(compliance.archive(asOwner, frameworkId));

    expect(await fails(compliance.updateProfiles(asOwner, frameworkId, []))).toMatchObject({
      _tag: "Invalid",
      message: "This framework is archived. Adopt it again to restore it.",
    });
    expect(await rows("SELECT status, profiles FROM framework WHERE workspace_id = $1")).toEqual([
      { status: "archived", profiles: ["security", "availability"] },
    ]);

    await ok(compliance.adopt(asOwner, { key: "soc2" }));
  });
});
