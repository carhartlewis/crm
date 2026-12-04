import { afterAll, describe, expect, test } from "bun:test";
import type { TrustCenterState } from "@comp/core/api";
import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import { Pool, type QueryResultRow } from "pg";
import { makeCompliance } from "../../Compliance.ts";
import type { ComplianceDeps } from "../../compliance/context.ts";
import { createMemoryComplianceFiles } from "../../compliance/files.ts";
import { dropFixtures, seedCatalog, seedWorkspace } from "../../compliance/fixtures.ts";
import { makeControls } from "../../Controls.ts";
import { makeEvidence } from "../../Evidence.ts";
import { makePolicies } from "../../Policies.ts";
import { makeRisks } from "../../Risks.ts";
import { makeTrustCenter } from "../../trust-center/TrustCenter.ts";
import { makeVendors } from "../../Vendors.ts";
import { makeHub } from "../hub-core.ts";
import { pgHubStore } from "../hub-store-pg.ts";
import type { DeliveryKey } from "../hub-store.ts";
import { holdOutbox } from "../outbox-test-lock.ts";
import { hubWriters } from "../writers/index.ts";
import { LISTENERS } from "./index.ts";

/**
 * Trust claims on local Postgres through the hub (spec 9.7, 13 phase 4 exit): one claim per
 * framework and linked control, eligible while the control passes; publishing records which
 * claims the site shows; a shown claim that is lost records `trust_center.claim_lost` once, and a
 * rerun records nothing new. Vendor and policy changes mark the site stale. It runs only when the
 * database has the trust tables.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.trust_claim') IS NOT NULL AND to_regclass('public.hub_delivery') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no trust tables");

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

const fails = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

const infraDb = infra ? createDb(infra) : null;

/** The SCF ids the live site shows. */
const shownControls = (state: TrustCenterState) =>
  (state.live?.frameworks ?? []).flatMap((framework) =>
    framework.controls.map((control) => control.scf_id),
  );

describe.skipIf(!infra)("trust claims on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const releaseId = `fixture-trust-${run}`;
  const workspaceId = `ws_trust_${run}`;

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

  const delivers: DeliveryKey[] = [];
  const logs: string[] = [];

  const hub = makeHub({
    store: pgHubStore(pool, db, () => createId(ID_PREFIXES.hub_delivery)),
    listeners: LISTENERS,
    writers: hubWriters,
    jobs: {
      deliver: async (key) => {
        delivers.push(key);
      },
      reconcile: async () => {},
      wake: async () => {},
    },
    runs: null,
    newId: (kind) => createId(ID_PREFIXES[kind]),
    now: () => Date.now(),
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

  const compliance = makeCompliance(deps);
  const controls = makeControls(deps);
  const evidence = makeEvidence(deps);
  const vendors = makeVendors(deps);
  const policies = makePolicies(deps);
  const trust = makeTrustCenter(deps);
  const risks = makeRisks(deps);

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

    const open = await pool.query(
      `SELECT listener, status, error FROM hub_delivery
        WHERE workspace_id = $1 AND status <> 'done' AND listener = ANY($2)`,
      [workspaceId, LISTENERS.map((listener) => listener.id)],
    );

    expect({ open: open.rows, logs: logs.splice(0) }).toEqual({ open: [], logs: [] });
  }

  const rows = async <T extends object>(sql: string, params: readonly unknown[] = []) =>
    (await pool.query<T & QueryResultRow>(sql, [workspaceId, ...params])).rows;

  const controlId = async (scfId: string) =>
    (
      await rows<{ id: string }>("SELECT id FROM control WHERE workspace_id = $1 AND scf_id = $2", [
        scfId,
      ])
    )[0]?.id ?? "";

  /**
   * Gives every open risk an owner, a treatment and a review date. Adoption provisions the
   * framework's SCF risks without them, so the risk register fails RSK-09 until they are set.
   */
  async function completeRisks() {
    const open = await rows<{ id: string }>(
      "SELECT id FROM risk WHERE workspace_id = $1 AND status = 'open' AND archived_at IS NULL",
    );

    const reviewDueAt = new Date(Date.now() + 90 * 86_400_000).toISOString();

    for (const risk of open) {
      // oxlint-disable-next-line no-await-in-loop -- a few fixture risks.
      await ok(
        risks.update(asOwner, risk.id, {
          owner_user_id: owner.userId,
          treatment: "mitigate",
          review_due_at: reviewDueAt,
        }),
      );
    }
  }

  /**
   * Archives the draft policies adoption provisioned from templates. This suite publishes its own
   * policy; a provisioned draft's failing signal would keep its controls from passing.
   */
  async function archiveProvisionedPolicies() {
    const provisioned = await rows<{ id: string }>(
      "SELECT id FROM policy WHERE workspace_id = $1 AND template_key IS NOT NULL",
    );

    for (const policy of provisioned) {
      // oxlint-disable-next-line no-await-in-loop -- a few fixture policies.
      await ok(policies.update(asOwner, policy.id, { archived: true }));
    }
  }

  /** Marks a control implemented and proves each of its items, so its state is `passing`. */
  async function pass(scfId: string) {
    const id = await controlId(scfId);

    if (scfId === "RSK-09") await completeRisks();

    await ok(controls.updateControl(asOwner, id, { status: "implemented" }));

    const items = await rows<{ evidence_id: string }>(
      "SELECT evidence_id FROM evidence_control WHERE workspace_id = $1 AND control_id = $2",
      [id],
    );

    for (const item of items) {
      // oxlint-disable-next-line no-await-in-loop -- a few fixture proofs.
      await ok(
        evidence.addProof(asOwner, item.evidence_id, {
          id: createId(ID_PREFIXES.evidence_proof),
          summary: `Proof for ${scfId}.`,
        }),
      );
    }

    await drain();
  }

  async function unpass(scfId: string) {
    await ok(controls.updateControl(asOwner, await controlId(scfId), { status: "in_progress" }));
    await drain();
  }

  const claims = () =>
    rows<{ id: string; scf_id: string; eligible: boolean; reason: string; updated_at: Date }>(
      `SELECT t.id, c.scf_id, t.eligible, t.reason, t.updated_at FROM trust_claim t
         JOIN control c ON c.id = t.control_id
        WHERE t.workspace_id = $1 ORDER BY c.scf_id`,
    );

  const claimOf = async (scfId: string) => (await claims()).find((claim) => claim.scf_id === scfId);

  const lostEvents = () =>
    rows<{ subject_id: string; payload: { frameworkId: string }; dedupe_key: string }>(
      `SELECT subject_id, payload, dedupe_key FROM workflow_event
        WHERE workspace_id = $1 AND type = 'trust_center.claim_lost' ORDER BY occurred_at, id`,
    );

  const staleAt = async () =>
    (
      await rows<{ stale_at: Date | null }>(
        "SELECT stale_at FROM trust_center WHERE workspace_id = $1",
      )
    )[0]?.stale_at;

  /**
   * Like `drain`, but holds back one listener's deliveries, as a queue that has not run them yet,
   * and returns them.
   */
  async function drainExcept(listenerId: string) {
    const held: DeliveryKey[] = [];

    for (let round = 0; round < 40; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another.
      const dispatched = await hub.dispatch();

      const keys = delivers.splice(0).filter((key) => key.workspaceId === workspaceId);

      held.push(...keys.filter((key) => key.listener === listenerId));

      for (const key of keys.filter((entry) => entry.listener !== listenerId)) {
        // oxlint-disable-next-line no-await-in-loop -- in order, as the queue would.
        await hub.deliver(key);
      }

      if (dispatched.events === 0 && keys.length === 0) break;
    }

    return held;
  }

  let frameworkId = "";

  afterAll(async () => {
    await pool.query("DELETE FROM hub_delivery WHERE workspace_id = $1", [workspaceId]);
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId,
      userIds: [owner.userId, member.userId],
    });
    await pool.end();
  });

  test("adoption gives one claim per framework and linked control, none eligible yet", async () => {
    await seedCatalog(pool, releaseId);
    await seedWorkspace(pool, workspaceId, [owner, member]);

    frameworkId = (await ok(compliance.adopt(asOwner, { key: "soc2" }))).id;
    await archiveProvisionedPolicies();
    await drain();

    const all = await claims();

    // 14 controls; RSK-09 is linked by two criteria and still has one claim.
    expect(all.length).toBe(14);
    expect(all.every((claim) => !claim.eligible && claim.reason === "incomplete")).toBe(true);
    expect((await ok(trust.state(asMember))).status).toBe("never_published");
  });

  test("a passing control gives an eligible claim; publishing records the claims the site shows", async () => {
    await pass("IAC-02");
    await pass("RSK-09");

    expect(await claimOf("IAC-02")).toMatchObject({ eligible: true, reason: "passing" });
    expect(await claimOf("RSK-09")).toMatchObject({ eligible: true, reason: "passing" });

    const eligible = await ok(trust.claims(asMember, { eligible: "true" }));

    expect(eligible.map((claim) => claim.control_id).toSorted()).toEqual(
      [await controlId("IAC-02"), await controlId("RSK-09")].toSorted(),
    );

    expect(await fails(trust.publish(asMember))).toMatchObject({ _tag: "Forbidden" });

    const published = await ok(trust.publish(asOwner));

    expect(published.revision).toBe(1);
    expect(published.txid).toBeGreaterThan(0);

    const state = await ok(trust.state(asMember));

    expect(state).toMatchObject({
      status: "published",
      revision: 1,
      published_by_id: owner.userId,
      stale_at: null,
    });
    expect(state.live?.frameworks.map((framework) => framework.framework_id)).toEqual([
      frameworkId,
    ]);
    expect(state.live?.frameworks[0]?.controls.map((control) => control.scf_id)).toEqual([
      "IAC-02",
      "RSK-09",
    ]);
  });

  test("a new subprocessor or a published policy marks the site stale; publishing again clears it", async () => {
    await ok(
      vendors.create(asOwner, {
        id: createId(ID_PREFIXES.vendor),
        name: "Amazon Web Services",
        domain: "aws.amazon.com",
        is_subprocessor: true,
      }),
    );
    await drain();

    const stale = await staleAt();

    expect(stale).toBeInstanceOf(Date);

    // A second change keeps the first change's time.
    const policyId = createId(ID_PREFIXES.policy);
    const versionId = createId(ID_PREFIXES.policy_version);

    await ok(policies.create(asOwner, { id: policyId, name: "Access Control Policy" }));
    await ok(
      policies.draftVersion(asOwner, policyId, {
        id: versionId,
        body: "# Access Control Policy\n\nAccess follows least privilege.",
        facts: {},
      }),
    );
    await ok(policies.publish(asOwner, policyId, versionId));
    await drain();

    expect(await staleAt()).toEqual(stale ?? null);

    const content = await ok(trust.content(asMember));

    expect(content.subprocessors.map((vendor) => vendor.name)).toEqual(["Amazon Web Services"]);
    expect(content.policies.map((policy) => policy.policy_id)).toEqual([policyId]);

    expect((await ok(trust.publish(asOwner))).revision).toBe(2);
    expect(await staleAt()).toBeNull();

    // A vendor that is not a subprocessor changes nothing the site shows.
    await ok(vendors.create(asOwner, { id: createId(ID_PREFIXES.vendor), name: "Figma" }));
    await drain();

    expect(await staleAt()).toBeNull();
  });

  test("a claim the site does not show records no loss", async () => {
    await pass("GOV-02");

    expect(await claimOf("GOV-02")).toMatchObject({ eligible: true });

    await unpass("GOV-02");

    expect(await claimOf("GOV-02")).toMatchObject({ eligible: false, reason: "incomplete" });
    expect(await lostEvents()).toEqual([]);
  });

  test("a shown claim that is lost records trust_center.claim_lost once", async () => {
    await unpass("IAC-02");

    const claim = await claimOf("IAC-02");

    expect(claim).toMatchObject({ eligible: false, reason: "incomplete" });

    const lost = await lostEvents();

    expect(lost).toEqual([
      {
        subject_id: claim?.id ?? "",
        payload: { frameworkId },
        dedupe_key: `claim_lost:${claim?.id}:${claim?.updated_at.toISOString()}`,
      },
    ]);
    expect(await staleAt()).toBeInstanceOf(Date);
  });

  test("a rerun of every listener writes no second claim and records no second loss", async () => {
    const before = await claims();

    for (const listener of LISTENERS) {
      // oxlint-disable-next-line no-await-in-loop -- one listener after another.
      await hub.reconcile(listener.id, workspaceId, false);
    }

    await drain();

    expect(await claims()).toEqual(before);
    expect((await lostEvents()).length).toBe(1);
  });

  test("archiving the framework loses the claims the site still shows", async () => {
    await ok(compliance.archive(asOwner, frameworkId));
    await drain();

    const all = await claims();

    expect(all.length).toBe(14);
    expect(all.every((claim) => claim.reason === "framework_archived" && !claim.eligible)).toBe(
      true,
    );

    const rsk = await claimOf("RSK-09");

    expect((await lostEvents()).map((event) => event.subject_id)).toEqual([
      (await claimOf("IAC-02"))?.id ?? "",
      rsk?.id ?? "",
    ]);
  });

  test("only owners and admins withdraw; a withdrawn site shows nothing", async () => {
    expect(await fails(trust.withdraw(asMember))).toMatchObject({ _tag: "Forbidden" });

    await ok(trust.withdraw(asOwner));

    const state = await ok(trust.state(asMember));

    expect(state).toMatchObject({ status: "withdrawn", revision: 2, live: null });
    expect(state.withdrawn_at).not.toBeNull();
  });

  test("publishing never shows a control that stopped passing before its claim's sync ran", async () => {
    await ok(compliance.adopt(asOwner, { key: "soc2" }));
    await drain();

    expect((await ok(trust.publish(asOwner))).revision).toBe(3);
    expect(shownControls(await ok(trust.state(asMember)))).toEqual(["RSK-09"]);

    // RSK-09 stops passing; every listener has run but `trust-claims`.
    await ok(controls.updateControl(asOwner, await controlId("RSK-09"), { status: "in_progress" }));
    const held = await drainExcept("trust-claims");

    expect(
      await rows("SELECT state FROM control WHERE workspace_id = $1 AND scf_id = 'RSK-09'"),
    ).not.toEqual([{ state: "passing" }]);
    expect(await claimOf("RSK-09")).toMatchObject({ eligible: true });

    // Publishing syncs the claims first: the site never shows it, and its loss is recorded.
    expect((await ok(trust.publish(asOwner))).revision).toBe(4);
    expect(shownControls(await ok(trust.state(asMember)))).toEqual([]);
    expect(await claimOf("RSK-09")).toMatchObject({ eligible: false });
    expect(await staleAt()).toBeNull();

    const rsk = await claimOf("RSK-09");

    expect((await lostEvents()).filter((event) => event.subject_id === rsk?.id).length).toBe(2);

    // The held delivery runs late and finds nothing to change.
    for (const key of held) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as the queue would.
      await hub.deliver(key);
    }

    await drain();

    expect(await staleAt()).toBeNull();
  });

  test("renaming or restoring a published policy marks the site stale", async () => {
    const [policy] = await rows<{ id: string }>(
      "SELECT id FROM policy WHERE workspace_id = $1 AND status = 'published'",
    );

    const policyId = policy?.id ?? "";

    await ok(policies.update(asOwner, policyId, { name: "Identity and Access Policy" }));
    await drain();

    expect(await staleAt()).toBeInstanceOf(Date);
    expect((await ok(trust.content(asMember))).policies.map((entry) => entry.name)).toEqual([
      "Identity and Access Policy",
    ]);

    await ok(trust.publish(asOwner));
    await ok(policies.update(asOwner, policyId, { archived: true }));
    await drain();
    await ok(trust.publish(asOwner));

    expect((await ok(trust.state(asMember))).live?.policies).toEqual([]);

    await ok(policies.update(asOwner, policyId, { archived: false }));
    await drain();

    expect(await staleAt()).toBeInstanceOf(Date);
    expect(
      (
        await rows<{ payload: object }>(
          `SELECT payload FROM workflow_event
          WHERE workspace_id = $1 AND type = 'policy.updated' ORDER BY occurred_at`,
        )
      ).map((event) => event.payload),
    ).toEqual([{ change: "name" }, { change: "restored" }]);
  });

  test("a new framework order records framework.reordered for each framework that moved", async () => {
    await pool.query("UPDATE framework SET sort = 5 WHERE id = $1", [frameworkId]);
    await ok(compliance.order(asOwner, [frameworkId]));
    await ok(compliance.order(asOwner, [frameworkId]));

    expect(
      await rows(
        "SELECT subject_id FROM workflow_event WHERE workspace_id = $1 AND type = 'framework.reordered'",
      ),
    ).toEqual([{ subject_id: frameworkId }]);

    await drain();
  });
});
