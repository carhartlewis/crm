import { afterAll, describe, expect, test } from "bun:test";
import { observedHash } from "@comp/compliance/policy-facts";
import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { JsonObject } from "@comp/workflows/json";
import { Effect } from "effect";
import { Pool, type QueryResultRow } from "pg";
import type { AgentCaller } from "../../chats/chat-agent.ts";
import type { ComplianceDeps } from "../../compliance/context-pg.ts";
import { createMemoryComplianceFiles } from "../../compliance/files-adapter.ts";
import { dropFixtures, seedWorkspace } from "../../compliance/fixtures-pg.ts";
import { complianceServices } from "../../compliance/testing.ts";
import { vendorServices } from "../../vendors/testing.ts";
import type { AgentSessionsService } from "../../workflows/engine/sessions.ts";
import { AGENT_OFF_DELAY_MS } from "../core/rules.ts";
import { pgHubStore } from "../hub-store-pg.ts";
import type { DeliveryKey } from "../hub-store.ts";
import { holdOutbox, makeTestHub } from "../testing.ts";
import { hubWriters } from "../writers/index.ts";
import { LISTENERS } from "./index.ts";
import { observedTools } from "./policy-drift-pg.ts";
import { DRAFT_SKILL, makePolicyDraft } from "./policy-draft/policy-draft.ts";
import { OPEN_TASK_ITEMS } from "../task-items-sql.ts";

/**
 * Policy drift on local Postgres through the hub (spec 9.4, 13 phase 3 exit): archiving Okta and
 * adding Google Workspace as vendors detects one drift, opens one drift task for the policy owner
 * and, once the agent is on, starts one draft session that saves one drift draft. With the agent
 * off the task still opens and the draft waits without counting attempts. It runs only when the
 * database has the compliance tables.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.policy') IS NOT NULL AND to_regclass('public.hub_delivery') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no compliance tables");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

const releaseOutbox = await holdOutbox(infra ? DATABASE_URL : null);

afterAll(releaseOutbox);

const ok = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const infraDb = infra ? createDb(infra) : null;

interface Started {
  readonly caller: AgentCaller;
  readonly message: string;
  readonly operationId: string;
  readonly outputSchema: JsonObject;
}

describe.skipIf(!infra)("policy drift on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_drift_${run}`;

  const owner = {
    userId: `user_owner_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-${run}@fixture.example`,
  };

  const author = {
    userId: `user_author_${run}`,
    role: "member" as const,
    name: "Paula Policy",
    email: `paula-${run}@fixture.example`,
  };

  const asOwner = { userId: owner.userId, activeWorkspaceId: workspaceId };
  const asAuthor = { userId: author.userId, activeWorkspaceId: workspaceId };

  let offset = 0;
  const delivers: DeliveryKey[] = [];

  const deps: ComplianceDeps = {
    db,
    hub: { record: (tx, event) => hub.recordIn(tx, event), wake: () => {} },
    files: createMemoryComplianceFiles(),
    now: () => new Date(Date.now() + offset),
    newId: (prefix) => createId(prefix),
  };

  const { policies } = complianceServices(deps);
  const { vendors } = vendorServices(deps);

  // The agent: off until a test turns it on. eve starts each operation id once; the session
  // follows its skill and saves the drift draft through the policies service, as the tool does.
  const started: Started[] = [];
  const sessionsByOperation = new Map<string, string>();
  let agentOn = false;

  const sessions: Pick<AgentSessionsService, "start"> = {
    start: Effect.fnUntraced(function* (
      caller: AgentCaller,
      message: string,
      operationId: string,
      outputSchema: JsonObject,
    ) {
      const known = sessionsByOperation.get(operationId);

      if (known) return known;

      const sessionId = `session_${sessionsByOperation.size + 1}`;

      sessionsByOperation.set(operationId, sessionId);
      started.push({ caller, message, operationId, outputSchema });

      const policyId = /"policy_id":"([^"]+)"/.exec(message)?.[1] ?? "";

      yield* policies
        .draftVersion(
          { userId: caller.id, activeWorkspaceId: caller.workspaceId ?? "" },
          policyId,
          {
            id: createId(ID_PREFIXES.policy_version),
            body: "# Access Control Policy\n\nGoogle Workspace is the identity provider of Fixture.",
            facts: { identity_provider: "google-workspace" },
            drift_fact: "identity_provider",
          },
          "agent",
        )
        .pipe(Effect.orDie);

      return sessionId;
    }),
  };

  const draft = makePolicyDraft({
    db,
    get sessions() {
      return agentOn ? sessions : null;
    },
  });

  const listeners = [...LISTENERS, draft];

  const hub = makeTestHub({
    store: pgHubStore(pool, db),
    listeners,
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
  });

  /** Dispatch and deliver until this workspace's events are all handled or waiting. */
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
  }

  const rows = async <T extends object>(sql: string, params: readonly unknown[] = []) =>
    (await pool.query<T & QueryResultRow>(sql, [workspaceId, ...params])).rows;

  const driftEvents = () =>
    rows<{
      id: string;
      type: string;
      subject_id: string;
      payload: { fact: string };
      dedupe_key: string;
      occurred_at: Date;
    }>(
      `SELECT id, type, subject_id, payload, dedupe_key, occurred_at FROM workflow_event
        WHERE workspace_id = $1 AND type LIKE 'policy.drift_%' ORDER BY occurred_at, id`,
    );

  const driftDeliveries = () =>
    rows<{ status: string; attempts: number; error_code: string | null }>(
      `SELECT status, attempts, error_code FROM hub_delivery
        WHERE workspace_id = $1 AND listener = 'policy-draft' ORDER BY created_at`,
    );

  const versions = (policyId: string) =>
    rows<{ id: string; status: string; source: string; drift_fact: string | null; facts: object }>(
      `SELECT id, status, source, drift_fact, facts FROM policy_version
        WHERE workspace_id = $1 AND policy_id = $2 ORDER BY revision`,
      [policyId],
    );

  const driftTasks = () =>
    rows<{
      subject_ref: string;
      status: string;
      assignee_user_id: string | null;
      due_at: Date | null;
      policy_id: string | null;
    }>(
      `SELECT subject_ref, status, assignee_user_id, due_at, policy_id FROM ${OPEN_TASK_ITEMS} task
        WHERE workspace_id = $1 AND producer = 'hub:tasks' AND subject_ref LIKE 'policy_drift:%'
        ORDER BY created_at`,
    );

  const policyId = createId(ID_PREFIXES.policy);
  const oktaId = createId(ID_PREFIXES.vendor);
  const googleId = createId(ID_PREFIXES.vendor);

  afterAll(async () => {
    await pool.query("DELETE FROM hub_delivery WHERE workspace_id = $1", [workspaceId]);
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId: `none-${run}`,
      userIds: [owner.userId, author.userId],
    });
  });

  test("setup: a published access control policy that names Okta, and Okta as a vendor", async () => {
    await seedWorkspace(pool, workspaceId, [owner, author]);

    await ok(
      policies.create(asOwner, {
        id: policyId,
        name: "Access Control Policy",
        owner_user_id: author.userId,
      }),
    );

    const first = createId(ID_PREFIXES.policy_version);

    await ok(
      policies.draftVersion(asAuthor, policyId, {
        id: first,
        body: "# Access Control Policy\n\nOkta is the identity provider of Fixture.",
        facts: { identity_provider: "okta" },
      }),
    );

    await ok(policies.publish(asOwner, policyId, first));

    // Publishing copies the version's facts to the policy.
    const [published] = await rows<{ facts: object }>(
      "SELECT facts FROM policy WHERE workspace_id = $1 AND id = $2",
      [policyId],
    );

    expect(published?.facts).toEqual({ identity_provider: "okta" });

    await ok(vendors.create(asOwner, { id: oktaId, name: "Okta", domain: "okta.com" }));
    await drain();

    expect((await ok(observedTools(db, workspaceId))).identity_provider).toEqual(["okta"]);
    expect(await driftEvents()).toEqual([]);
  });

  test("Okta archived and Google Workspace added: one drift, one task, the draft waits for the agent", async () => {
    await ok(
      vendors.create(asOwner, {
        id: googleId,
        name: "Google Workspace",
        domain: "workspace.google.com",
      }),
    );
    await drain();

    // Both in use: the policy still holds.
    expect(await driftEvents()).toEqual([]);

    await ok(vendors.update(asOwner, oktaId, { archived: true }));
    await drain();

    const hash = observedHash(["google-workspace"]);
    const events = await driftEvents();

    expect(
      events.map((event) => [event.type, event.subject_id, event.payload, event.dedupe_key]),
    ).toEqual([
      [
        "policy.drift_detected",
        policyId,
        { fact: "identity_provider" },
        `drift:${policyId}:identity_provider:${hash}:1`,
      ],
    ]);

    // The drift task opens for the policy owner, due 30 days after the detection, although the
    // agent is off.
    const [detected] = events;

    if (!detected) throw new Error("no drift event");

    expect(await driftTasks()).toEqual([
      {
        subject_ref: `policy_drift:${policyId}:identity_provider`,
        status: "open",
        assignee_user_id: author.userId,
        due_at: new Date(detected.occurred_at.getTime() + 30 * 86_400_000),
        policy_id: policyId,
      },
    ]);

    // The agent is off: the draft waits, without counting an attempt, and nothing is drafted.
    expect(await driftDeliveries()).toEqual([
      { status: "pending", attempts: 0, error_code: "agent_off" },
    ]);
    expect(started).toEqual([]);
    expect((await versions(policyId)).map((version) => version.source)).toEqual(["member"]);

    // Another vendor change with the same tools in use detects nothing new.
    await ok(vendors.update(asOwner, googleId, { criticality: "high" }));
    await drain();
    expect(await driftEvents()).toHaveLength(1);
    expect(await driftTasks()).toHaveLength(1);
  });

  test("with the agent on, the draft starts once and saves one drift draft that is not published", async () => {
    agentOn = true;
    offset += AGENT_OFF_DELAY_MS;

    const key: DeliveryKey = { listener: "policy-draft", workspaceId, subjectKey: policyId };

    expect(await hub.deliver(key)).toBe("done");

    const hash = observedHash(["google-workspace"]);

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      caller: {
        id: author.userId,
        workspaceId,
        permissionMode: "auto",
        record: { kind: "policy", id: policyId },
      },
      operationId: `drift:${policyId}:identity_provider:${hash}:1`,
    });
    expect(started[0]?.message).toContain(`Follow your ${DRAFT_SKILL} skill.`);
    expect(started[0]?.message).toContain('"tools_in_use":["google-workspace"]');

    const drafts = (await versions(policyId)).filter((version) => version.source === "drift");

    expect(drafts).toMatchObject([
      {
        status: "draft",
        drift_fact: "identity_provider",
        facts: { identity_provider: "google-workspace" },
      },
    ]);

    // The draft never publishes itself.
    const [policy] = await rows<{ status: string; published_version_id: string; facts: object }>(
      "SELECT status, published_version_id, facts FROM policy WHERE workspace_id = $1 AND id = $2",
      [policyId],
    );

    expect(policy).toMatchObject({ status: "published", facts: { identity_provider: "okta" } });
    expect(policy?.published_version_id).not.toBe(drafts[0]?.id);

    // A replay of the delivery starts the same operation: no second session, no second draft.
    expect(await hub.deliver(key)).toBe("idle");
    expect(sessionsByOperation.size).toBe(1);

    // One drift task and one draft version are open.
    await drain();
    expect((await driftTasks()).map((task) => task.status)).toEqual(["open"]);
    expect(drafts).toHaveLength(1);
  });

  test("declining the drift draft emits policy.declined, which closes the drift task", async () => {
    const drift = (await versions(policyId)).find((version) => version.source === "drift");

    if (!drift) throw new Error("no drift draft");

    await ok(policies.decline(asOwner, policyId, drift.id));

    const [declined] = await rows<{
      id: string;
      type: string;
      subject_id: string;
      payload: object;
      occurred_at: Date;
    }>(
      `SELECT id, type, subject_id, payload, occurred_at FROM workflow_event
        WHERE workspace_id = $1 AND type = 'policy.declined'`,
    );

    if (!declined) throw new Error("no policy.declined");

    expect(declined.payload).toEqual({ versionId: drift.id });

    await drain();

    // Its record left its task (ADR 0059).
    expect(await driftTasks()).toEqual([]);
  });

  test("a declined drift stays closed after its events are pruned", async () => {
    // What the hub's prune does a week after the events are handled, for this workspace only.
    await pool.query(
      `DELETE FROM workflow_event e WHERE e.workspace_id = $1 AND e.processed_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM hub_delivery d WHERE d.event_id = e.id
                          AND d.status IN ('pending', 'running'))`,
      [workspaceId],
    );

    // A later vendor change with the same tools in use detects nothing again.
    await ok(vendors.update(asOwner, googleId, { criticality: "low" }));
    await drain();

    expect(await driftEvents()).toEqual([]);
    // Its record left its task (ADR 0059).
    expect(await driftTasks()).toEqual([]);
    expect(sessionsByOperation.size).toBe(1);
  });

  test("a drift draft gives its fact's new value, and a newer one replaces the waiting one", async () => {
    const refused = await Effect.runPromise(
      Effect.flip(
        policies.draftVersion(asAuthor, policyId, {
          id: createId(ID_PREFIXES.policy_version),
          body: "# Access Control Policy",
          drift_fact: "identity_provider",
        }),
      ),
    );

    expect(refused.message).toContain("A drift draft gives the new identity_provider");

    const first = createId(ID_PREFIXES.policy_version);
    const second = createId(ID_PREFIXES.policy_version);

    for (const id of [first, second]) {
      // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
      await ok(
        policies.draftVersion(asAuthor, policyId, {
          id,
          body: "# Access Control Policy\n\nGoogle Workspace is the identity provider.",
          facts: { identity_provider: "google-workspace" },
          drift_fact: "identity_provider",
        }),
      );
    }

    const drafts = (await versions(policyId)).filter((version) =>
      [first, second].includes(version.id),
    );

    expect(drafts.map((version) => [version.id, version.status, version.source])).toEqual([
      [first, "superseded", "drift"],
      [second, "draft", "drift"],
    ]);

    // A member's draft without facts keeps the policy's.
    const kept = createId(ID_PREFIXES.policy_version);

    await ok(
      policies.draftVersion(asAuthor, policyId, { id: kept, body: "# Access Control Policy" }),
    );

    expect((await versions(policyId)).find((version) => version.id === kept)).toMatchObject({
      source: "member",
      drift_fact: null,
      facts: { identity_provider: "okta" },
    });
  });

  test("Okta back in use resolves the open drift once", async () => {
    await ok(vendors.update(asOwner, oktaId, { archived: false }));
    await drain();

    const events = await driftEvents();

    expect(events.map((event) => [event.type, event.dedupe_key])).toEqual([
      ["policy.drift_resolved", `drift_resolved:${policyId}:identity_provider:1`],
    ]);

    // Resolved: another change that still matches records nothing.
    await ok(vendors.update(asOwner, oktaId, { criticality: "high" }));
    await drain();
    expect(await driftEvents()).toHaveLength(1);
  });

  test("the same drift coming back is detected again and reopens the task", async () => {
    await ok(vendors.update(asOwner, oktaId, { archived: true }));
    await drain();

    const hash = observedHash(["google-workspace"]);

    expect((await driftEvents()).map((event) => [event.type, event.dedupe_key])).toEqual([
      ["policy.drift_resolved", `drift_resolved:${policyId}:identity_provider:1`],
      ["policy.drift_detected", `drift:${policyId}:identity_provider:${hash}:2`],
    ]);
    expect((await driftTasks()).map((task) => task.status)).toEqual(["open"]);
  });

  test("publishing a version that matches the tools in use resolves the drift and closes its task", async () => {
    const fixed = createId(ID_PREFIXES.policy_version);

    await ok(
      policies.draftVersion(asAuthor, policyId, {
        id: fixed,
        body: "# Access Control Policy\n\nGoogle Workspace is the identity provider.",
        facts: { identity_provider: "google-workspace" },
      }),
    );
    await ok(policies.publish(asOwner, policyId, fixed));
    await drain();

    expect((await driftEvents()).map((event) => [event.type, event.dedupe_key]).at(-1)).toEqual([
      "policy.drift_resolved",
      `drift_resolved:${policyId}:identity_provider:2`,
    ]);
    // Its record left its task (ADR 0059).
    expect(await driftTasks()).toEqual([]);
  });

  test("members on the workspace domain are seen through their sign-in provider", async () => {
    await pool.query(
      `INSERT INTO account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt")
       VALUES ($1, $2, 'microsoft', $3, now(), now())`,
      [`acc_${run}`, `ms_${run}`, author.userId],
    );

    // Okta is archived again by now.
    expect((await ok(observedTools(db, workspaceId))).identity_provider).toEqual([
      "google-workspace",
      "microsoft-entra",
    ]);

    // An address off the workspace domain is not the workspace's identity provider.
    await pool.query(`UPDATE "user" SET email = $2 WHERE id = $1`, [
      author.userId,
      `paula-${run}@elsewhere.example`,
    ]);

    expect((await ok(observedTools(db, workspaceId))).identity_provider).toEqual([
      "google-workspace",
    ]);
  });
});
