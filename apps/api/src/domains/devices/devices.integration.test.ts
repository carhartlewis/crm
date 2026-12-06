import { afterAll, describe, expect, test } from "bun:test";
import { deviceSignals } from "@comp/compliance/adapters";
import type { DeviceCheckClaim } from "@comp/core/api";
import { createDb } from "@comp/core/db";
import { DEDUPE_KEYS, type HubEvent } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { Pool, type QueryResultRow } from "pg";
import { Compliance } from "../compliance/compliance.ts";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import { ComplianceStore } from "../compliance/compliance-store.ts";
import type { ComplianceDeps } from "../compliance/context-pg.ts";
import { createMemoryComplianceFiles } from "../compliance/files-adapter.ts";
import {
  dropFixtures,
  FIXTURE_FDI,
  seedCatalog,
  seedWorkspace,
} from "../compliance/fixtures-pg.ts";
import { pgHubStore } from "../hub/hub-store-pg.ts";
import type { DeliveryKey } from "../hub/hub-store.ts";
import { LISTENERS } from "../hub/listeners/index.ts";
import { holdOutbox, makeTestHub } from "../hub/testing.ts";
import { hubWriters } from "../hub/writers/index.ts";
import { DEVICE_CLOCK_ROWS } from "./clock.ts";
import { Kv } from "../../platform/kv.ts";
import { Devices } from "./devices.ts";
import { DevicesStore } from "./devices-store.ts";
import { deviceSourceReaders } from "./sources-pg.ts";
import { deviceTaskOps } from "./tasks-pg.ts";
import { challengeOf } from "./tokens.ts";
import { OPEN_TASK_ITEMS } from "../hub/task-items-sql.ts";

/**
 * Devices on local Postgres (spec 9.6, 13 phase 4 exit): a Mac enrols with a one-time code and
 * its PKCE verifier, checks in with FileVault off, and its row, its person's check and one
 * `device.checked` per run land; the fleet signal fails `CRY-07.1`, and its person gets a task
 * for each check that does not pass. The clock finds it 7 days later; its person leaving opens
 * Collect or wipe, which its removal closes. The same check-in also runs through the real hub.
 * It skips without the local database of `turbo dev`.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.device') IS NOT NULL AND to_regclass('public.hub_delivery') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no phase 4 tables");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

const releaseOutbox = await holdOutbox(infra ? DATABASE_URL : null);

afterAll(releaseOutbox);

const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

// The suite body runs even when it is skipped, so the client exists only with a pool.
const infraDb = infra ? createDb(infra) : null;

describe.skipIf(!infra)("devices on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_fixture_devices_${run}`;

  const owner = {
    userId: `user_owner_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-${run}@fixture.example`,
  };

  const member = {
    userId: `user_member_${run}`,
    role: "member" as const,
    name: "Pat Person",
    email: `pat-${run}@fixture.example`,
  };

  const managerPersonId = createId(ID_PREFIXES.person);
  const personId = createId(ID_PREFIXES.person);
  const asMember = { userId: member.userId, activeWorkspaceId: workspaceId };
  const asOwner = { userId: owner.userId, activeWorkspaceId: workspaceId };
  let clock = new Date("2026-12-03T12:00:00.000Z");
  const delivers: DeliveryKey[] = [];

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
    now: () => clock.getTime(),
  });

  const deps: ComplianceDeps = {
    db,
    hub: { record: hub.recordIn, wake: () => {} },
    files: createMemoryComplianceFiles(),
    now: () => clock,
    newId: (prefix) => createId(prefix),
  };

  // The services over the hand-made deps, on a test clock set to `clock` before each call.
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Layer.mergeAll(
        Devices.layer.pipe(Layer.provide(DevicesStore.layer)),
        Compliance.layer.pipe(Layer.provide(ComplianceStore.layer)),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ComplianceKit, deps),
            Layer.succeed(
              Kv,
              createMemoryKv(() => clock.getTime()),
            ),
          ),
        ),
      ),
      TestClock.layer(),
    ),
  );

  const at = <A, E>(effect: Effect.Effect<A, E>) =>
    TestClock.setTime(clock.getTime()).pipe(Effect.andThen(effect));

  const ok = <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromise(at(effect));

  const exit = <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromiseExit(at(effect));

  const { devices, compliance } = runtime.runSync(
    Effect.gen(function* () {
      return { devices: yield* Devices, compliance: yield* Compliance };
    }),
  );

  const rows = async <T extends object>(sql: string, params: readonly unknown[] = []) =>
    (await pool.query<T & QueryResultRow>(sql, [workspaceId, ...params])).rows;

  const events = (type: string) =>
    rows<{ subject_id: string; dedupe_key: string; payload: object }>(
      `SELECT subject_id, dedupe_key, payload FROM workflow_event
        WHERE workspace_id = $1 AND type = $2 ORDER BY occurred_at`,
      [type],
    );

  // SAFETY: each type gets the payload its catalog entry declares.
  const event = (type: "device.checked" | "device.removed" | "person.updated", subjectId: string) =>
    ({
      id: "evt",
      type,
      workspaceId,
      subjectId,
      actorUserId: null,
      occurredAt: clock,
      payload:
        type === "device.checked"
          ? { compliant: "no" }
          : type === "person.updated"
            ? { status: "leaving" }
            : {},
      depth: 0,
    }) as HubEvent;

  const taskOps = (type: "device.checked" | "device.removed" | "person.updated", subject: string) =>
    db.transaction((tx) =>
      runtime.runPromise(
        deviceTaskOps(
          { tx, workspaceId, now: clock, lock: () => Effect.void },
          event(type, subject),
        ),
      ),
    );

  const fileVault = (status: "pass" | "fail"): DeviceCheckClaim => ({
    kind: "disk_encryption",
    status,
    observed_at: clock.toISOString(),
    evidence: {
      command: "/usr/bin/fdesetup status",
      exit_code: 0,
      stdout: status === "pass" ? "FileVault is On." : "FileVault is Off.",
      duration_ms: 40,
    },
  });

  let token = "";
  let deviceId = "";

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId: `fixture-devices-${run}`,
      userIds: [owner.userId, member.userId],
    });
    await runtime.dispose();
    await pool.end();
  });

  test("setup: a workspace whose member is a person with a manager", async () => {
    await seedWorkspace(pool, workspaceId, [owner, member]);

    await pool.query(
      `INSERT INTO person (id, workspace_id, user_id, name, email, status, source)
       VALUES ($1, $2, $3, 'Olive Owner', $4, 'active', 'member'),
              ($5, $2, $6, 'Pat Person', $7, 'active', 'member')`,
      [
        managerPersonId,
        workspaceId,
        owner.userId,
        owner.email,
        personId,
        member.userId,
        member.email,
      ],
    );

    await pool.query("UPDATE person SET manager_person_id = $1 WHERE id = $2", [
      managerPersonId,
      personId,
    ]);
  });

  test("a member enrols a Mac with a one-time code and the PKCE verifier", async () => {
    const enrolment = await ok(
      devices.startEnrolment(asMember, { code_challenge: challengeOf(VERIFIER) }),
    );

    expect(enrolment.workspace).toEqual({ id: workspaceId, name: "Fixture" });

    const enrolled = await ok(
      devices.enrol({
        code: enrolment.code,
        code_verifier: VERIFIER,
        device: {
          device_key: `8D3F0A6C-${run}`,
          name: "Work MacBook",
          hostname: "work-macbook",
          platform: "macos",
          os_version: "26.1",
          agent_version: "0.1.0",
        },
      }),
    );

    token = enrolled.token;
    deviceId = enrolled.device_id;

    expect(enrolled).toMatchObject({
      expected_checks: ["disk_encryption", "firewall", "os_up_to_date"],
      workspace: { id: workspaceId, name: "Fixture" },
      person: { name: "Pat Person" },
    });

    // The code works once.
    const again = await exit(
      devices.enrol({
        code: enrolment.code,
        code_verifier: VERIFIER,
        device: {
          device_key: "other",
          name: "Other",
          hostname: "other",
          platform: "macos",
          os_version: "26.1",
          agent_version: "0.1.0",
        },
      }),
    );

    expect(Exit.isFailure(again)).toBe(true);

    const [stored] = await rows<{ token_hash: string }>(
      "SELECT token_hash FROM device WHERE workspace_id = $1",
    );

    expect(stored?.token_hash).not.toBe(token);
  });

  test("a device that fails disk encryption fails CRY-07.1 and opens a task per check that does not pass", async () => {
    const device = await ok(devices.authenticate(token));

    expect(device).toEqual({ deviceId, workspaceId, personId, viaPreviousToken: false });

    const runId = crypto.randomUUID();
    const input = { run_id: runId, agent_version: "0.1.0", checks: [fileVault("fail")] };
    const checked = await ok(devices.checkIn(device, input));

    expect(checked.status).toBe("fail");
    expect(checked.checks.map((check) => [check.kind, check.status, check.reason])).toEqual([
      ["disk_encryption", "fail", "disabled"],
      ["firewall", "unknown", "not_reported"],
      ["os_up_to_date", "pass", "enabled"],
    ]);

    // A retried check-in records nothing new.
    await ok(devices.checkIn(device, input));

    expect(await events("device.checked")).toEqual([
      {
        subject_id: deviceId,
        dedupe_key: DEDUPE_KEYS.deviceCheckIn(deviceId, runId),
        payload: { compliant: "no" },
      },
    ]);

    expect(
      await rows("SELECT kind, subject_id, status FROM person_check WHERE workspace_id = $1"),
    ).toEqual([{ kind: "device", subject_id: deviceId, status: "failed" }]);

    // The person check's decision is recorded once: the retry changed nothing.
    expect((await events("person_check.decided")).map((row) => row.payload)).toEqual([
      { kind: "device", status: "failed" },
    ]);

    const state = await db.transaction((tx) =>
      deviceSourceReaders.device.read(tx, workspaceId, "disk_encryption"),
    );

    expect(state).not.toBeNull();

    if (state) {
      expect(
        deviceSignals(state, clock).map((draft) => [draft.scfControlId, draft.outcome]),
      ).toEqual([
        ["CRY-07.1", "fail"],
        ["MDM-04", "fail"],
      ]);
    }

    const opened = (await taskOps("device.checked", deviceId)).flatMap((op) =>
      op.op === "ensure" ? [op.task] : [],
    );

    // The firewall the agent did not report fails the fleet too, so it gets its own task.
    expect(opened).toEqual([
      expect.objectContaining({
        rule: "device_check",
        subjectRef: `device:${deviceId}:disk_encryption`,
        title: "Turn on disk encryption on Work MacBook",
        assigneeUserId: member.userId,
        links: { personId },
      }),
      expect.objectContaining({
        rule: "device_check",
        subjectRef: `device:${deviceId}:firewall`,
        title: "Check firewall on Work MacBook",
        assigneeUserId: member.userId,
      }),
    ]);
  });

  test("the me endpoint shows the device, its person and its checks", async () => {
    const me = await ok(devices.me({ deviceId, workspaceId, personId, viaPreviousToken: false }));

    expect(me).toMatchObject({
      device: { id: deviceId, name: "Work MacBook", platform: "macos" },
      workspace: { name: "Fixture" },
      person: { name: "Pat Person" },
      status: "fail",
    });
  });

  test("the clock finds the device 7 days after its newest check-in", async () => {
    const moment = new Date(clock.getTime() + 7 * 86_400_000);

    const found = await pool.query<{ kind: string; id: string; at: Date } & QueryResultRow>(
      DEVICE_CLOCK_ROWS,
      [new Date(moment.getTime() - 300_000), moment],
    );

    expect(found.rows.filter((row) => row.id === deviceId).map((row) => row.kind)).toEqual([
      "device_last_check_in",
    ]);

    const early = await pool.query(DEVICE_CLOCK_ROWS, [
      new Date(moment.getTime() - 600_000),
      new Date(moment.getTime() - 300_000),
    ]);

    expect(early.rows.filter((row) => row.id === deviceId)).toEqual([]);
  });

  test("a token older than 30 days rotates; the old one works for its grace period", async () => {
    clock = new Date(clock.getTime() + 31 * 86_400_000);

    const device = await ok(devices.authenticate(token));

    const checked = await ok(
      devices.checkIn(device, {
        run_id: crypto.randomUUID(),
        agent_version: "0.1.0",
        checks: [fileVault("fail")],
      }),
    );

    expect(checked.token).toMatch(/^da1_/);
    expect(await ok(devices.authenticate(token))).toEqual({ ...device, viaPreviousToken: true });
    expect(await ok(devices.authenticate(checked.token ?? ""))).toEqual(device);

    clock = new Date(clock.getTime() + 8 * 86_400_000);

    expect(Exit.isFailure(await exit(devices.authenticate(token)))).toBe(true);

    token = checked.token ?? "";
  });

  test("a rotation whose answer is lost never locks the agent out", async () => {
    clock = new Date(clock.getTime() + 31 * 86_400_000);

    const old = token;

    const input = {
      run_id: crypto.randomUUID(),
      agent_version: "0.1.0",
      checks: [fileVault("fail")],
    };

    // The check-in rotates the token, and its answer never reaches the agent.
    const lost = await ok(devices.checkIn(await ok(devices.authenticate(old)), input));

    expect(lost.token).toMatch(/^da1_/);

    // The agent retries the run with the token it holds: the stored answer comes with a new one.
    const retried = await ok(devices.checkIn(await ok(devices.authenticate(old)), input));

    expect(retried.token).toMatch(/^da1_/);
    expect(retried.token).not.toBe(lost.token);
    expect(Exit.isFailure(await exit(devices.authenticate(lost.token ?? "")))).toBe(true);

    // That answer is lost too: a later run with the old token gets another, and the old token
    // keeps a fresh grace period.
    clock = new Date(clock.getTime() + 6 * 86_400_000);

    const later = await ok(
      devices.checkIn(await ok(devices.authenticate(old)), {
        ...input,
        run_id: crypto.randomUUID(),
      }),
    );

    expect(later.token).toMatch(/^da1_/);

    clock = new Date(clock.getTime() + 6 * 86_400_000);

    expect(await ok(devices.authenticate(old))).toMatchObject({ viaPreviousToken: true });

    // Once the agent uses the new token, the old one ends with its grace period.
    const current = await ok(devices.authenticate(later.token ?? ""));

    expect(current).toMatchObject({ deviceId, viaPreviousToken: false });
    expect(
      (await ok(devices.checkIn(current, { ...input, run_id: crypto.randomUUID() }))).token,
    ).toBeUndefined();

    clock = new Date(clock.getTime() + 2 * 86_400_000);

    expect(Exit.isFailure(await exit(devices.authenticate(old)))).toBe(true);

    token = later.token ?? "";
  });

  test("a person leaving opens Collect or wipe; removing the device closes it", async () => {
    const leftAt = new Date(clock.getTime() + 14 * 86_400_000);

    await pool.query("UPDATE person SET status = 'leaving', left_at = $1 WHERE id = $2", [
      leftAt,
      personId,
    ]);

    expect(
      (await taskOps("person.updated", personId)).flatMap((op) =>
        op.op === "ensure" && op.task.rule === "device_return" ? [op.task] : [],
      ),
    ).toEqual([
      expect.objectContaining({
        subjectRef: `device_return:${deviceId}`,
        title: "Collect or wipe Work MacBook",
        assigneeUserId: owner.userId,
        dueAt: leftAt,
      }),
    ]);

    // Only its person, owners and admins remove a device; here, the owner.
    await ok(devices.remove(asOwner, deviceId));
    await ok(devices.remove(asOwner, deviceId));

    expect((await events("device.removed")).map((row) => row.subject_id)).toEqual([deviceId]);

    const ops = await taskOps("device.removed", deviceId);

    expect(ops.filter((op) => op.op === "ensure")).toEqual([]);
    expect(ops).toContainEqual({
      op: "close",
      rule: "device_return",
      subjectRef: `device_return:${deviceId}`,
    });

    // The removed device's token ends with it. Its person check stays, expired, and the end
    // is recorded once.
    expect(Exit.isFailure(await exit(devices.authenticate(token)))).toBe(true);
    expect(
      await rows(
        "SELECT kind, subject_id, status FROM person_check WHERE workspace_id = $1 AND kind = 'device'",
      ),
    ).toEqual([{ kind: "device", subject_id: deviceId, status: "expired" }]);
    const decisions = (await events("person_check.decided")).map((row) => row.payload);
    const expired = { kind: "device", status: "expired" };

    expect(decisions.at(-1)).toEqual(expired);
    expect(decisions.filter((payload) => Bun.deepEquals(payload, expired))).toHaveLength(1);
  });

  test("through the hub: the check-in fails CRY-07.1 and opens its person's tasks", async () => {
    // SOC 2 adopted, with CRY-07.1 linked to CC6.1 in the fixture release.
    const releaseId = `fixture-devices-${run}`;

    await seedCatalog(pool, releaseId);
    await pool.query(
      `INSERT INTO scf_domain (release_id, code, name, principle, intent, sort)
         VALUES ($1, 'CRY', 'CRY', 'Principle', 'Intent', 99)`,
      [releaseId],
    );
    await pool.query(
      `INSERT INTO scf_control (release_id, id, domain_code, name, description, question, weight,
           cadence, scrm_tiers, compensating_ids, maturity, baselines, legacy_ids)
         VALUES ($1, 'CRY-07.1', 'CRY', 'Encrypting Storage Media', 'Encrypt storage media.',
           'Is storage media encrypted?', 8, 'annual', '{}', '{}', '{}', '{}', '{}')`,
      [releaseId],
    );
    await pool.query(
      `INSERT INTO scf_requirement_control (release_id, requirement_id, control_id, relationship,
           strength)
         VALUES ($1, $2, 'CRY-07.1', 'intersects_with', 5)`,
      [releaseId, `${FIXTURE_FDI}:CC6.1`],
    );
    await ok(compliance.adopt(asOwner, { key: "soc2" }));

    await pool.query("UPDATE person SET status = 'active', left_at = NULL WHERE id = $1", [
      personId,
    ]);

    const enrolment = await ok(
      devices.startEnrolment(asMember, { code_challenge: challengeOf(VERIFIER) }),
    );

    const enrolled = await ok(
      devices.enrol({
        code: enrolment.code,
        code_verifier: VERIFIER,
        device: {
          device_key: `8D3F0A6C-${run}`,
          name: "Work MacBook",
          hostname: "work-macbook",
          platform: "macos",
          os_version: "26.1",
          agent_version: "0.1.0",
        },
      }),
    );

    token = enrolled.token;

    const device = await ok(devices.authenticate(enrolled.token));

    await ok(
      devices.checkIn(device, {
        run_id: crypto.randomUUID(),
        agent_version: "0.1.0",
        checks: [fileVault("fail")],
      }),
    );

    for (let round = 0; round < 20; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another.
      const dispatched = await hub.dispatch();
      const keys = delivers.splice(0).filter((key) => key.workspaceId === workspaceId);

      for (const key of keys) {
        // oxlint-disable-next-line no-await-in-loop -- in order, as the queue would.
        await hub.deliver(key);
      }

      if (dispatched.events === 0 && keys.length === 0) break;
    }

    expect(
      await rows(
        `SELECT scf_control_id, outcome FROM control_signal
            WHERE workspace_id = $1 AND source_kind = 'device' AND source_id = 'disk_encryption'
            ORDER BY scf_control_id`,
      ),
    ).toEqual([
      { scf_control_id: "CRY-07.1", outcome: "fail" },
      { scf_control_id: "MDM-04", outcome: "fail" },
    ]);

    // The fleet signal is medium with no fix-by: an open signal, so the control cannot pass,
    // but never blocking (spec 7.0, 9.6).
    expect(
      await rows(
        `SELECT scf_id, state, open_signals, blocking_signals FROM control
            WHERE workspace_id = $1 AND scf_id = 'CRY-07.1'`,
      ),
    ).toEqual([{ scf_id: "CRY-07.1", state: "incomplete", open_signals: 1, blocking_signals: 0 }]);

    expect(
      await rows(
        `SELECT subject_ref, assignee_user_id FROM ${OPEN_TASK_ITEMS} task
            WHERE workspace_id = $1 AND producer LIKE 'hub:%' AND subject_ref LIKE 'device:%'
            ORDER BY subject_ref`,
      ),
    ).toEqual([
      {
        subject_ref: `device:${enrolled.device_id}:disk_encryption`,
        assignee_user_id: member.userId,
      },
      {
        subject_ref: `device:${enrolled.device_id}:firewall`,
        assignee_user_id: member.userId,
      },
    ]);
  });

  test("the clock finds a device that never checked in 7 days after its enrolment", async () => {
    const enrolment = await ok(
      devices.startEnrolment(asMember, { code_challenge: challengeOf(VERIFIER) }),
    );

    const enrolled = await ok(
      devices.enrol({
        code: enrolment.code,
        code_verifier: VERIFIER,
        device: {
          device_key: `0B1C-${run}`,
          name: "Spare MacBook",
          hostname: "spare-macbook",
          platform: "macos",
          os_version: "26.1",
          agent_version: "0.1.0",
        },
      }),
    );

    const [created] = await rows<{ created_at: Date }>(
      "SELECT created_at FROM device WHERE workspace_id = $1 AND id = $2",
      [enrolled.device_id],
    );

    const moment = new Date((created?.created_at ?? clock).getTime() + 7 * 86_400_000);

    const found = await pool.query<{ kind: string; id: string } & QueryResultRow>(
      DEVICE_CLOCK_ROWS,
      [new Date(moment.getTime() - 300_000), moment],
    );

    expect(
      found.rows.filter((row) => row.id === enrolled.device_id).map((row) => row.kind),
    ).toEqual(["device_last_check_in"]);
  });

  test("a device stops working when its person's user is deleted", async () => {
    expect(await ok(devices.authenticate(token))).toMatchObject({ personId });

    await pool.query(`DELETE FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [
      workspaceId,
      member.userId,
    ]);
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [member.userId]);

    expect(
      await rows("SELECT user_id, status FROM person WHERE workspace_id = $1 AND id = $2", [
        personId,
      ]),
    ).toEqual([{ user_id: null, status: "active" }]);
    expect(Exit.isFailure(await exit(devices.authenticate(token)))).toBe(true);
  });
});
