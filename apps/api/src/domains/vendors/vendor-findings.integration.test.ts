import { afterAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import type { JevClient, JevRequest } from "@comp/memory/jev";
import { Clock, Effect, Layer, ManagedRuntime } from "effect";
import { Pool, type QueryResultRow } from "pg";
import type { ComplianceDeps } from "../compliance/context-pg.ts";
import { createMemoryComplianceFiles } from "../compliance/files-adapter.ts";
import { complianceServices } from "../compliance/testing.ts";
import {
  dropFixtures,
  FIXTURE_FDI,
  seedCatalog,
  seedWorkspace,
} from "../compliance/fixtures-pg.ts";
import { pgHubStore } from "../hub/hub-store-pg.ts";
import type { DeliveryKey } from "../hub/hub-store.ts";
import { linkCacheKey } from "../hub/listeners/control-link/candidates.ts";
import { makeControlLink } from "../hub/listeners/control-link/control-link.ts";
import { LISTENERS } from "../hub/listeners/index.ts";
import type { ReportReading } from "../hub/listeners/vendor-reports/reading.ts";
import { makeVendorReports } from "../hub/listeners/vendor-reports/vendor-reports.ts";
import { hubWriters } from "../hub/writers/index.ts";
import { writeJevLinks } from "../hub/writers/links-pg.ts";
import { pgConnectionStore } from "../connections/connections-store-pg.ts";
import { integrations } from "@comp/integrations";
import { ApiKeyChecker } from "../connections/api-key-checker.ts";
import { createApiKeyChecker } from "../connections/api-keys-adapter.ts";
import { AwsSts } from "../connections/aws/aws-sts.ts";
import {
  ConnectionSettings,
  type ConnectionSettingsService,
} from "../connections/connection-settings.ts";
import { Connections } from "../connections/connections.ts";
import { ConnectionStore } from "../connections/connections-store.ts";
import { createCredentialSealer } from "../connections/credentials-adapter.ts";
import { scanSessionsLayer } from "../connections/scan-sessions.ts";
import { fakeSts, type FakeRole, TEST_SECRET } from "../connections/testing.ts";
import { ConnectionUpstreams } from "../connections/upstreams.ts";
import { makeConnectionUpstreams } from "../connections/upstreams-adapter.ts";
import { Kv } from "../../platform/kv.ts";
import { ScanRunnerPort } from "../scans/runner.ts";
import { ScanJobs } from "../scans/scan-jobs.ts";
import { memoryScanJobs } from "../scans/scan-jobs-memory.ts";
import { ScanStore } from "../scans/scan-store.ts";
import { Scans } from "../scans/scans.ts";
import { ScanQueuePort } from "../scans/scans-port.ts";
import { createFixtureRunner, FIXTURE_ACCOUNT, fixtureOutput } from "../scans/fixture-runner.ts";
import { SYSTEM_PRESETS } from "../workflows/system-presets.ts";
import { ProvisionPresets, Provisioning } from "../workflows/workflow-provision.ts";
import { WorkflowStore } from "../workflows/workflow-store.ts";
import { pgWorkflowStore } from "../workflows/workflow-store-pg.ts";
import { pgScanStore } from "../scans/scan-store-pg.ts";
import { noVendorLogos, vendorServices } from "./testing.ts";
import { VendorLogos } from "./vendor-logos.ts";
import { holdOutbox, makeTestHub } from "../hub/testing.ts";
import { OPEN_TASK_ITEMS } from "../hub/task-items-sql.ts";

/**
 * Vendor connections, scans, findings, control links and reports on local Postgres (spec 9.1,
 * 9.3, 13 phase 2 exit, 14): an owner connects AWS through a fixture role, scan jobs run with a
 * fixture runner, the `control-link` and `vendor-reports` listeners run through the real hub,
 * the clock moves fix-by dates and expiries, and the tasks and control states follow. It skips
 * without the local database of `turbo dev`.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.vendor_finding') IS NOT NULL AND to_regclass('public.source_control_link') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no phase 2 tables");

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

/** No network in this suite: an app's server answers nothing. */
const offline = async (): Promise<Response> => {
  throw new Error("offline");
};

/** A `Clock` whose time is `now()`; sleeps and monotonic time stay the live clock's. */
const clockOf = (now: () => number): Clock.Clock => {
  const live = Clock.Clock.defaultValue();

  return {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => BigInt(now()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(now()) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => live.sleep(duration),
  };
};

const infraDb = infra ? createDb(infra) : null;

const BUCKET_CHECK = "s3_bucket_public_access_block";

const DAY_MS = 86_400_000;

const ROLE = `arn:aws:iam::${FIXTURE_ACCOUNT}:role/CompAI-VendorAccess-fixture`;

describe.skipIf(!infra)("vendor findings on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is.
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

  // The clock: moved forward to pass fix-by dates and expiries, as the compliance suite does.
  let offset = 0;
  const nowMs = () => Date.now() + offset;
  const delivers: DeliveryKey[] = [];
  const logs: string[] = [];
  const kv = createMemoryKv();
  const files = createMemoryComplianceFiles();
  const jevAsked: JevRequest[] = [];

  /**
   * Jev links the bucket check, and the requirement about a customer's tenant, to DCH-01 with its
   * first item; other checks and requirements to nothing.
   */
  const jev: JevClient = {
    decide: async (request) => {
      jevAsked.push(request);

      // SAFETY: control-link's question always sends this state (`linkQuestions`).
      const state = request.state as { source: string; controls: Record<string, { id: string }> };

      const answers = Object.fromEntries(
        Object.entries(state.controls).flatMap(([key, control]) => {
          const linked =
            control.id === "DCH-01" &&
            (state.source.includes("bucket") || state.source.includes("tenant"));

          return [
            [`link_${key}`, { type: "boolean" as const, probability: linked ? 0.9 : 0.2 }],
            [`item_${key}`, { type: "choice" as const, choice: "e0", probability: 0.8 }],
          ];
        }),
      );

      return { model: "fixture", answers };
    },
  };

  const reading: ReportReading = {
    kind: "soc2_type2",
    auditPeriod: { start: "2026-01-01", end: "2026-06-30" },
    opinion: "unqualified",
    exceptions: [{ text: "One access review was late.", criteria: ["CC6.2"] }],
    carveOuts: [],
    certificateExpiry: null,
    scope: "The Acme platform.",
    scopeCoversService: "yes",
    customerRequirements: [
      "Customers restrict access to their tenant to authorised users.",
      "Customers review their users' access every quarter.",
    ],
  };

  const reportRead: unknown[] = [];

  const store = pgHubStore(pool, db, () => createId(ID_PREFIXES.hub_delivery));

  const listeners = [
    ...LISTENERS,
    makeControlLink({ db, jev, cache: kv }),
    makeVendorReports({
      db,
      files,
      reader: {
        read: (input) =>
          Effect.sync(() => {
            reportRead.push(input.kind);

            return reading;
          }),
      },
      cache: kv,
    }),
  ];

  const hub = makeTestHub({
    store,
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
    now: nowMs,
    log: (message) => {
      logs.push(message);
    },
  });

  const recorder = { record: hub.recordIn, wake: () => {} };

  const deps: ComplianceDeps = {
    db,
    hub: recorder,
    files,
    now: () => new Date(nowMs()),
    newId: (prefix) => createId(prefix),
  };

  const { compliance, reads } = complianceServices(deps);
  const { vendors, findings, documents } = vendorServices(deps);
  const scans = pgScanStore(db, recorder);

  // AWS knows the roles in `roles`; the scan jobs run Prowler's stored output.
  const roles: FakeRole[] = [];
  const sts = fakeSts(roles);
  const runner = createFixtureRunner();
  const scanQueue = memoryScanJobs();
  const scanJobs = scanQueue.queued;

  // Connections and scans from their layers over Postgres, on the test's moved clock.
  const settings: ConnectionSettingsService = {
    oauth: {
      clientName: "Comp AI",
      redirectUrl: "http://api.test/api/connections/callback",
      fetch: offline,
    },
    oauthClients: {},
    page: new URL("http://web.test/settings/connections"),
    aws: { region: "us-east-1", templateBaseUrl: "https://templates.test" },
    entries: integrations,
    sealer: createCredentialSealer(TEST_SECRET),
    legacy: { open: async () => Promise.reject(new Error("not legacy")) },
  };

  const ports = Layer.mergeAll(
    Layer.succeed(ConnectionStore, pgConnectionStore(db, recorder)),
    Layer.succeed(ConnectionSettings, settings),
    Layer.effect(
      ConnectionUpstreams,
      makeConnectionUpstreams({
        oauth: settings.oauth,
        fetch: offline,
        logo: async () => null,
        checkServer: async () => false,
      }),
    ),
    Layer.succeed(AwsSts, sts),
    Layer.succeed(ApiKeyChecker, createApiKeyChecker({ fetch: offline })),
    Layer.succeed(Kv, kv),
    Layer.succeed(VendorLogos, noVendorLogos),
  );

  const scansLayer = Scans.layer.pipe(
    Layer.provide([
      Layer.succeed(ScanStore, scans),
      Layer.succeed(ScanRunnerPort, runner),
      Layer.succeed(ScanJobs, scanQueue.jobs),
      scanSessionsLayer.pipe(Layer.provide(ports)),
    ]),
  );

  const clock = clockOf(nowMs);

  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Connections.layer.pipe(
        Layer.provide(ScanQueuePort.layer.pipe(Layer.provide(scansLayer))),
        Layer.provide(ports),
      ),
      scansLayer,
    ).pipe(Layer.provideMerge(Layer.succeed(Clock.Clock, clock))),
  );

  const { connections, core } = runtime.runSync(
    Effect.gen(function* () {
      return { connections: yield* Connections, core: yield* Scans };
    }),
  );

  /** Runs an effect on the test's clock. */
  const ok = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.provideService(effect, Clock.Clock, clock));

  const fails = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.provideService(Effect.flip(effect), Clock.Clock, clock));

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
      [workspaceId, listeners.map((listener) => listener.id)],
    );

    expect({ open: open.rows, logs: logs.splice(0) }).toEqual({ open: [], logs: [] });
  }

  const rows = async <T extends object>(sql: string, params: readonly unknown[] = []) =>
    (await pool.query<T & QueryResultRow>(sql, [workspaceId, ...params])).rows;

  const events = async (type: string) =>
    rows<{ subject_id: string; payload: Record<string, string> }>(
      "SELECT subject_id, payload FROM workflow_event WHERE workspace_id = $1 AND type = $2 ORDER BY occurred_at",
      [type],
    );

  const links = async (sourceId: string) =>
    rows<{
      scf_control_id: string;
      linked_by: string;
      confidence: number | null;
      evidence_code: string | null;
      removed_at: Date | null;
    }>(
      `SELECT scf_control_id, linked_by, confidence, evidence_code, removed_at
         FROM source_control_link WHERE workspace_id = $1 AND source_id = $2
        ORDER BY scf_control_id`,
      [sourceId],
    );

  // The open record of a hub task (ADR 0059): a closed one has no row.
  const hubTasks = (subjectRef: string) =>
    rows<{ status: string; assignee_user_id: string | null; title: string; due_at: Date | null }>(
      `SELECT status, assignee_user_id, title, due_at FROM ${OPEN_TASK_ITEMS} task
        WHERE workspace_id = $1 AND producer LIKE 'hub:%' AND subject_ref = $2`,
      [subjectRef],
    );

  const control = async (scfId: string) =>
    (
      await rows<{
        id: string;
        state: string;
        open_signals: number;
        blocking_signals: number;
        accepted_until: Date | null;
      }>(
        `SELECT id, state, open_signals, blocking_signals, accepted_until FROM control
          WHERE workspace_id = $1 AND scf_id = $2`,
        [scfId],
      )
    )[0];

  const proofs = async (code: string) =>
    rows<{ origin_kind: string; summary: string; revoked_at: Date | null }>(
      `SELECT p.origin_kind, p.summary, p.revoked_at FROM evidence_proof p
         JOIN evidence e ON e.id = p.evidence_id
        WHERE p.workspace_id = $1 AND e.code = $2 ORDER BY p.created_at`,
      [code],
    );

  const findingSignals = async (findingId: string) =>
    rows<{ scf_control_id: string; outcome: string; severity: string | null; fix_by: Date | null }>(
      `SELECT scf_control_id, outcome, severity, fix_by FROM control_signal
        WHERE workspace_id = $1 AND source_kind = 'vendor_finding' AND source_id = $2
        ORDER BY scf_control_id`,
      [findingId],
    );

  /** Moves the clock to a moment, runs the clock's pass and the hub. */
  async function clockAt(moment: number) {
    offset = moment - Date.now();
    await hub.clock();
    await drain();
  }

  const vendorId = createId(ID_PREFIXES.vendor);
  let connectionId = "";
  let bucketFinding = "";
  let logsFinding = "";

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId,
      userIds: [owner.userId, member.userId],
    });
    await pool.end();
  });

  /** A manual scan job that runs Prowler's stored output. */
  async function scanWith(output: ReturnType<typeof fixtureOutput>) {
    runner.push(output);

    const started = await ok(core.start(connectionId, "manual"));

    if (!started) throw new Error("no scan");

    const outcome = await ok(core.run(started.scanId));

    const [scan] = await rows<{ found: number; reopened: number; fixed: number }>(
      "SELECT found, reopened, fixed FROM vendor_scan WHERE workspace_id = $1 AND id = $2",
      [started.scanId],
    );

    return { scanId: started.scanId, outcome, counts: scan };
  }

  test("setup: a workspace with SOC 2 whose controls include DCH-01 and VPM-06, and an AWS vendor", async () => {
    await seedCatalog(pool, releaseId);

    for (const [code, name] of [
      ["DCH", "Data Classification & Handling"],
      ["VPM", "Vulnerability & Patch Management"],
      ["TPM", "Third-Party Management"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
      await pool.query(
        `INSERT INTO scf_domain (release_id, code, name, principle, intent, sort)
         VALUES ($1, $2, $3, 'Principle', 'Intent', 90) ON CONFLICT DO NOTHING`,
        [releaseId, code, name],
      );
    }

    for (const [id, domain, name, description, erl] of [
      [
        "DCH-01",
        "DCH",
        "Data Protection",
        "Protect storage buckets from public access.",
        "E-DCH-01",
      ],
      [
        "VPM-06",
        "VPM",
        "Vulnerability Remediation Process",
        "Remediate vulnerabilities.",
        "E-VPM-09",
      ],
      ["TPM-18", "TPM", "Third-Party Deficiency Remediation", "Remediate deficiencies.", null],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- a few fixture rows.
      await pool.query(
        `INSERT INTO scf_control (release_id, id, domain_code, name, description, weight, cadence,
           scrm_tiers, compensating_ids, maturity, baselines, legacy_ids)
         VALUES ($1, $2, $3, $4, $5, 10, 'annual', '{}', '{}', '{}', '{}', '{}')
         ON CONFLICT DO NOTHING`,
        [releaseId, id, domain, name, description],
      );

      if (erl) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await pool.query(
          `INSERT INTO scf_evidence_request (release_id, id, area, artifact, description)
           VALUES ($1, $2, 'Area', $3, 'An artifact.') ON CONFLICT DO NOTHING`,
          [releaseId, erl, `Artifact ${erl}`],
        );
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await pool.query(
          `INSERT INTO scf_evidence_request_control (release_id, erl_id, control_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [releaseId, erl, id],
        );
      }

      // SOC 2's CC6.1 reaches the control, so adoption copies it into the workspace.
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await pool.query(
        `INSERT INTO scf_requirement_control (release_id, requirement_id, control_id, relationship,
           strength)
         VALUES ($1, $2, $3, 'intersects_with', 5) ON CONFLICT DO NOTHING`,
        [releaseId, `${FIXTURE_FDI}:CC6.1`, id],
      );
    }

    await seedWorkspace(pool, workspaceId, [owner, member]);

    // Every core check is a system workflow in the workspace (ADR 0057): each delivery and each
    // scan below is also a run of one.
    expect(
      await Effect.runPromise(
        Effect.gen(function* () {
          return yield* (yield* Provisioning).provisionWorkspace(workspaceId);
        }).pipe(
          Effect.provide(
            Provisioning.layer.pipe(
              Layer.provide([
                Layer.succeed(
                  WorkflowStore,
                  pgWorkflowStore(pool, kv, () => createId(ID_PREFIXES.workflow_event)),
                ),
                Layer.succeed(ProvisionPresets, { presets: SYSTEM_PRESETS, retired: [] }),
              ]),
            ),
          ),
        ),
      ),
    ).toBe(SYSTEM_PRESETS.length);

    await ok(compliance.adopt(asOwner, { key: "soc2" }));
    await ok(
      vendors.create(asOwner, {
        id: vendorId,
        name: "AWS",
        domain: "aws.amazon.com",
        criticality: "high",
        owner_user_id: owner.userId,
      }),
    );

    // The member owns the controls a finding links to.
    await pool.query(
      `UPDATE control SET owner_user_id = $2
        WHERE workspace_id = $1 AND scf_id IN ('DCH-01', 'VPM-06')`,
      [workspaceId, member.userId],
    );
    await drain();

    const [vendor] = await rows<{ integration: string | null }>(
      "SELECT integration FROM vendor WHERE workspace_id = $1 AND id = $2",
      [vendorId],
    );

    expect(vendor?.integration).toBe("aws");
    expect((await control("DCH-01"))?.state).toBe("incomplete");
  });

  test("an owner connects AWS through a fixture role: the first scan starts, every 24 h", async () => {
    // A member may not connect a workspace entry.
    expect(await fails(connections.start(asMember, vendorId, {}))).toMatchObject({
      _tag: "Forbidden",
    });

    const started = await ok(connections.start(asOwner, vendorId, {}));

    if (started.kind !== "aws-role") throw new Error("Expected an aws-role start");

    const externalId =
      /"sts:ExternalId": "([A-Za-z0-9_-]+)"/.exec(started.cloudshell_script)?.[1] ?? "";

    roles.push({ arn: ROLE, externalId });

    const saved = await ok(
      connections.complete(asOwner, started.connection_id, { kind: "aws-role", role_arn: ROLE }),
    );

    connectionId = saved.connection_id;

    const [row] = await rows<{
      status: string;
      account_key: string;
      scan_interval_minutes: number;
      credentials: string;
    }>(
      `SELECT status, account_key, scan_interval_minutes, credentials FROM connection
        WHERE workspace_id = $1 AND id = $2`,
      [connectionId],
    );

    expect(row).toMatchObject({
      status: "active",
      account_key: FIXTURE_ACCOUNT,
      scan_interval_minutes: 1440,
    });
    expect(row?.credentials).not.toContain(externalId);

    // The first scan is queued by the connect; its job holds only the scan id.
    const queued = await rows<{ id: string; trigger: string; status: string }>(
      "SELECT id, trigger, status FROM vendor_scan WHERE workspace_id = $1 AND connection_id = $2",
      [connectionId],
    );

    expect(queued).toEqual([{ id: scanJobs[0] ?? "", trigger: "connect", status: "queued" }]);
    expect(await events("vendor.connected")).toHaveLength(1);

    // The agent's vendor read shows the connection, never its credentials.
    const read = await ok(reads.vendor(asMember, vendorId));

    expect(read.connections).toEqual([
      expect.objectContaining({
        id: connectionId,
        key: "aws",
        account: FIXTURE_ACCOUNT,
        status: "active",
        scan_interval_minutes: 1440,
      }),
    ]);
    expect(JSON.stringify(read)).not.toContain(externalId);
    expect(JSON.stringify(read)).not.toContain(row?.credentials ?? "?");

    await drain();
  });

  test("one active scan per connection", async () => {
    const again = await ok(core.start(connectionId, "manual"));

    expect(again).toMatchObject({ scanId: scanJobs[0], active: true });
    expect(scanJobs).toHaveLength(1);
  });

  test("the first scan imports its findings; Jev links each check once, cached without a workspace", async () => {
    runner.push(
      fixtureOutput({
        findings: [
          {
            checkId: BUCKET_CHECK,
            title: "S3 bucket public access block",
            resourceUid: "arn:aws:s3:::invoices",
            severity: "critical",
            region: "us-east-1",
          },
          {
            checkId: BUCKET_CHECK,
            title: "S3 bucket public access block",
            resourceUid: "arn:aws:s3:::logs",
            severity: "critical",
            region: "us-east-1",
          },
          {
            checkId: "ec2_instance_older_than",
            title: "Instance age",
            resourceUid: "i-1",
            severity: "informational",
          },
        ],
      }),
    );

    expect(await ok(core.run(scanJobs[0] ?? ""))).toBe("done");

    // The sandbox got the account and the role's short-lived credentials, never the role itself.
    expect(runner.runs.map((target) => target.accountId)).toEqual([FIXTURE_ACCOUNT]);
    expect(sts.assumed).toContain(`comp-vendor-scan:${ROLE}`);

    const [scan] = await rows<{ found: number; reopened: number; fixed: number; status: string }>(
      "SELECT found, reopened, fixed, status FROM vendor_scan WHERE workspace_id = $1 AND id = $2",
      [scanJobs[0]],
    );

    expect(scan).toEqual({ found: 3, reopened: 0, fixed: 0, status: "done" });
    expect(await events("vendor_finding.found")).toHaveLength(3);
    expect(await events("vendor_scan.completed")).toHaveLength(1);

    // The scan is one run of the scan check, with its summary (ADR 0057).
    const [scanRun] = await rows<{
      id: string;
      status: string;
      trigger_type: string;
      driver: string;
    }>(
      `SELECT r.id, r.status, r.trigger_type, r.driver FROM workflow_run r
         JOIN workflow w ON w.id = r.workflow_id
        WHERE r.workspace_id = $1 AND w.preset_key = 'check:vendor-scans' AND r.request_key = $2`,
      [`scan:${scanJobs[0]}`],
    );

    expect(scanRun).toMatchObject({ status: "succeeded", trigger_type: "manual", driver: "scans" });

    const [scanStep] = await rows<{ status: string; output: unknown }>(
      "SELECT status, output FROM workflow_step_run WHERE workspace_id = $1 AND run_id = $2",
      [scanRun?.id],
    );

    expect(scanStep).toEqual({
      status: "succeeded",
      output: {
        summary: {
          scanId: scanJobs[0],
          vendorId,
          connectionId,
          coverage: "full",
          found: 3,
          reopened: 0,
          fixed: 0,
        },
      },
    });

    await drain();

    // Every delivery of the workspace is a succeeded run of its check, once.
    const [checkRuns] = await rows<{ deliveries: number; runs: number; open: number }>(
      `SELECT count(*)::int AS deliveries, count(DISTINCT d.run_id)::int AS runs,
              count(*) FILTER (WHERE r.status <> 'succeeded')::int AS open
         FROM hub_delivery d LEFT JOIN workflow_run r ON r.id = d.run_id
        WHERE d.workspace_id = $1`,
    );

    expect(checkRuns?.deliveries).toBeGreaterThan(0);
    expect(checkRuns).toMatchObject({ runs: checkRuns?.deliveries, open: 0 });

    const rowsByResource = await rows<{ id: string; resource_id: string; suppressed: boolean }>(
      "SELECT id, resource_id, suppressed FROM vendor_finding WHERE workspace_id = $1 ORDER BY resource_id",
    );

    bucketFinding =
      rowsByResource.find((row) => row.resource_id === "arn:aws:s3:::invoices")?.id ?? "";
    logsFinding = rowsByResource.find((row) => row.resource_id === "arn:aws:s3:::logs")?.id ?? "";

    expect(rowsByResource.find((row) => row.resource_id === "i-1")?.suppressed).toBe(true);

    expect(await links(bucketFinding)).toEqual([
      {
        scf_control_id: "DCH-01",
        linked_by: "jev",
        confidence: 0.9,
        evidence_code: "E-DCH-01",
        removed_at: null,
      },
    ]);

    // One question for the bucket check, used by both buckets; the instance check shares no word
    // with any control, so it had no candidates and no question.
    expect(jevAsked).toHaveLength(1);
    expect(
      await kv.get(linkCacheKey(releaseId, "vendor_finding", `aws:${BUCKET_CHECK}`)),
    ).not.toBeNull();
    expect(JSON.stringify(jevAsked)).not.toContain(FIXTURE_ACCOUNT);
    expect(JSON.stringify(jevAsked)).not.toContain("invoices");
  });

  test("with no link from Jev, a finding falls back to VPM-06 and E-VPM-09", async () => {
    const instance =
      (
        await rows<{ id: string }>(
          "SELECT id FROM vendor_finding WHERE workspace_id = $1 AND resource_id = 'i-1'",
        )
      )[0]?.id ?? "";

    expect(await links(instance)).toEqual([
      {
        scf_control_id: "VPM-06",
        linked_by: "rule",
        confidence: null,
        evidence_code: "E-VPM-09",
        removed_at: null,
      },
    ]);
  });

  test("a critical finding opens one task for its control's owner, and blocks the control after fix-by", async () => {
    const [signal] = await findingSignals(logsFinding);

    expect(signal).toMatchObject({
      scf_control_id: "DCH-01",
      outcome: "fail",
      severity: "critical",
    });

    const [finding] = await rows<{ first_found_at: Date }>(
      "SELECT first_found_at FROM vendor_finding WHERE workspace_id = $1 AND id = $2",
      [logsFinding],
    );

    const fixBy = (finding?.first_found_at.getTime() ?? 0) + 7 * DAY_MS;

    expect(signal?.fix_by?.getTime()).toBe(fixBy);
    expect(await hubTasks(`signal:vendor_finding:${logsFinding}`)).toEqual([
      expect.objectContaining({
        status: "open",
        assignee_user_id: member.userId,
        title: "Fix S3 bucket public access block on arn:aws:s3:::logs",
      }),
    ]);

    // Before fix-by the fail counts but does not block.
    expect(await control("DCH-01")).toMatchObject({
      state: "incomplete",
      open_signals: 2,
      blocking_signals: 0,
    });

    await clockAt(fixBy + 60_000);

    expect(await control("DCH-01")).toMatchObject({ state: "failing", blocking_signals: 2 });
    expect(await events("control_signal.overdue")).toHaveLength(2);
    // Still one task per finding.
    expect(await hubTasks(`signal:vendor_finding:${logsFinding}`)).toHaveLength(1);
  });

  test("removing every link of an open critical finding puts it on VPM-06; it never stops counting", async () => {
    // A control that no framework of the workspace puts in scope takes no new link.
    await pool.query(
      `INSERT INTO scf_control (release_id, id, domain_code, name, description, weight, cadence,
         scrm_tiers, compensating_ids, maturity, baselines, legacy_ids)
       VALUES ($1, 'VPM-99', 'VPM', 'Out of scope', 'Not in any framework.', 10, 'annual',
         '{}', '{}', '{}', '{}', '{}')
       ON CONFLICT DO NOTHING`,
      [releaseId],
    );

    expect(
      await fails(
        findings.updateLinks(asMember, {
          source_kind: "vendor_finding",
          source_id: logsFinding,
          links: [{ scf_control_id: "VPM-99" }],
        }),
      ),
    ).toMatchObject({ _tag: "Invalid" });

    await ok(
      findings.updateLinks(asMember, {
        source_kind: "vendor_finding",
        source_id: logsFinding,
        links: [],
      }),
    );

    expect(
      (await links(logsFinding)).map((link) => [
        link.scf_control_id,
        link.linked_by,
        link.evidence_code,
        link.removed_at !== null,
      ]),
    ).toEqual([
      ["DCH-01", "jev", "E-DCH-01", true],
      ["VPM-06", "rule", "E-VPM-09", false],
    ]);

    await drain();

    // Still a critical fail, now on VPM-06, and its fix task stays open.
    expect(
      (await findingSignals(logsFinding)).map((row) => [row.scf_control_id, row.outcome]),
    ).toEqual([
      ["DCH-01", "void"],
      ["VPM-06", "fail"],
    ]);
    expect(await control("VPM-06")).toMatchObject({ open_signals: 1, blocking_signals: 1 });
    expect((await hubTasks(`signal:vendor_finding:${logsFinding}`))[0]?.status).toBe("open");

    // The same empty edit again changes nothing, and Jev adds the fallback back after it too.
    await ok(
      findings.updateLinks(asMember, {
        source_kind: "vendor_finding",
        source_id: logsFinding,
        links: [],
      }),
    );
    await db.transaction((tx) =>
      Effect.runPromise(
        writeJevLinks(
          tx,
          { workspaceId, now: new Date(), emit: async () => {} },
          "vendor_finding",
          logsFinding,
          [],
          { scfControlId: "VPM-06", evidenceCode: "E-VPM-09" },
        ),
      ),
    );

    expect((await links(logsFinding)).filter((link) => link.removed_at === null)).toEqual([
      expect.objectContaining({ scf_control_id: "VPM-06", linked_by: "rule" }),
    ]);

    // The member links DCH-01 again, with its item: the fallback goes.
    await ok(
      findings.updateLinks(asMember, {
        source_kind: "vendor_finding",
        source_id: logsFinding,
        links: [{ scf_control_id: "DCH-01", evidence_code: "E-DCH-01" }],
      }),
    );
    await drain();

    expect(
      (await findingSignals(logsFinding)).map((row) => [row.scf_control_id, row.outcome]),
    ).toEqual([
      ["DCH-01", "fail"],
      ["VPM-06", "void"],
    ]);
    expect(await control("VPM-06")).toMatchObject({ open_signals: 0, blocking_signals: 0 });
  });

  test("a member's link wins over Jev, and a removed link is never added again", async () => {
    await ok(
      findings.updateLinks(asMember, {
        source_kind: "vendor_finding",
        source_id: bucketFinding,
        links: [{ scf_control_id: "VPM-06", evidence_code: "E-VPM-09" }],
      }),
    );

    const after = await links(bucketFinding);

    expect(
      after.map((link) => [link.scf_control_id, link.linked_by, link.removed_at !== null]),
    ).toEqual([
      ["DCH-01", "jev", true],
      ["VPM-06", "member", false],
    ]);
    expect((await events("control_link.changed")).at(-1)?.subject_id).toBe(bucketFinding);

    await db.transaction((tx) =>
      Effect.runPromise(
        writeJevLinks(
          tx,
          { workspaceId, now: new Date(), emit: async () => {} },
          "vendor_finding",
          bucketFinding,
          [{ scfControlId: "DCH-01", confidence: 0.9, evidenceCode: "E-DCH-01" }],
          { scfControlId: "VPM-06", evidenceCode: "E-VPM-09" },
        ),
      ),
    );

    expect(
      (await links(bucketFinding)).map((link) => [
        link.scf_control_id,
        link.linked_by,
        link.removed_at !== null,
      ]),
    ).toEqual([
      ["DCH-01", "jev", true],
      ["VPM-06", "member", false],
    ]);

    expect(
      await fails(
        findings.updateLinks(asMember, {
          source_kind: "vendor_finding",
          source_id: bucketFinding,
          links: [{ scf_control_id: "VPM-06", evidence_code: "E-HRS-17" }],
        }),
      ),
    ).toMatchObject({ _tag: "Invalid" });

    await drain();

    // The bucket's signal follows its links: off DCH-01, onto VPM-06.
    expect(
      (await findingSignals(bucketFinding)).map((row) => [row.scf_control_id, row.outcome]),
    ).toEqual([
      ["DCH-01", "void"],
      ["VPM-06", "fail"],
    ]);
    expect(await control("VPM-06")).toMatchObject({ state: "failing", blocking_signals: 1 });
    expect(await control("DCH-01")).toMatchObject({ blocking_signals: 1 });
  });

  test("wont_fix on a critical finding needs an acceptance, which only owners and admins give", async () => {
    expect(
      await fails(findings.setStatus(asMember, bucketFinding, { status: "wont_fix" })),
    ).toMatchObject({
      _tag: "AcceptanceRequired",
    });

    const expiresAt = nowMs() + 30 * DAY_MS;

    const acceptance = {
      id: createId(ID_PREFIXES.risk_acceptance),
      residual_likelihood: 2,
      residual_impact: 3,
      expires_at: new Date(expiresAt).toISOString(),
    };

    expect(
      await fails(findings.setStatus(asMember, bucketFinding, { status: "wont_fix", acceptance })),
    ).toMatchObject({ _tag: "Forbidden" });

    await ok(findings.setStatus(asOwner, bucketFinding, { status: "wont_fix", acceptance }));

    const [finding] = await rows<{ status: string; risk_id: string | null; resolved_by: string }>(
      "SELECT status, risk_id, resolved_by FROM vendor_finding WHERE workspace_id = $1 AND id = $2",
      [bucketFinding],
    );

    expect(finding).toMatchObject({ status: "wont_fix", resolved_by: "member" });

    const [risk] = await rows<{ source_kind: string; source_id: string; treatment: string }>(
      "SELECT source_kind, source_id, treatment FROM risk WHERE workspace_id = $1 AND id = $2",
      [finding?.risk_id],
    );

    expect(risk).toEqual({
      source_kind: "vendor_finding",
      source_id: bucketFinding,
      treatment: "accept",
    });
    expect(await events("risk.accepted")).toEqual([
      { subject_id: acceptance.id, payload: { riskId: finding?.risk_id ?? "" } },
    ]);
    expect((await events("vendor_finding.status_changed")).at(-1)?.payload).toEqual({
      status: "wont_fix",
    });

    // The same acceptance again changes nothing.
    await ok(findings.setStatus(asOwner, bucketFinding, { status: "wont_fix", acceptance }));
    expect(await events("risk.accepted")).toHaveLength(1);

    await drain();

    // The acceptance stops the block and closes the fix task.
    expect((await findingSignals(bucketFinding)).at(-1)).toMatchObject({
      scf_control_id: "VPM-06",
      outcome: "accepted",
    });
    expect(await control("VPM-06")).toMatchObject({ blocking_signals: 0, open_signals: 0 });
    expect((await control("VPM-06"))?.accepted_until?.getTime()).toBe(expiresAt);
    expect((await control("VPM-06"))?.state).not.toBe("failing");
    expect(await hubTasks(`signal:vendor_finding:${bucketFinding}`)).toEqual([]);

    // 14 days before the expiry: renew or fix.
    await clockAt(expiresAt - 14 * DAY_MS + 60_000);

    expect(await hubTasks(`risk_acceptance:${finding?.risk_id}`)).toEqual([
      expect.objectContaining({
        status: "open",
        title: "Renew or fix: S3 bucket public access block on arn:aws:s3:::invoices",
      }),
    ]);
    expect(await control("VPM-06")).toMatchObject({ blocking_signals: 0 });

    // At the expiry the finding fails again, with a week to fix, and its task opens again.
    await clockAt(expiresAt + 60_000);

    const expired = (await findingSignals(bucketFinding)).find(
      (row) => row.scf_control_id === "VPM-06",
    );

    expect(expired).toMatchObject({ outcome: "fail", severity: "critical" });
    expect(expired?.fix_by?.getTime()).toBe(expiresAt + 7 * DAY_MS);
    expect((await hubTasks(`signal:vendor_finding:${bucketFinding}`))[0]?.status).toBe("open");
    expect(await control("VPM-06")).toMatchObject({ blocking_signals: 0, accepted_until: null });

    // Past that fix-by the control is blocked again.
    await clockAt(expiresAt + 7 * DAY_MS + 60_000);

    expect(await control("VPM-06")).toMatchObject({ state: "failing", blocking_signals: 1 });
  });

  test("a partial scan verifies nothing", async () => {
    const { counts, outcome } = await scanWith(
      fixtureOutput({
        full: false,
        findings: [
          {
            checkId: BUCKET_CHECK,
            resourceUid: "arn:aws:s3:::invoices",
            severity: "critical",
            region: "us-east-1",
          },
        ],
        passes: [{ checkId: BUCKET_CHECK, resourceId: "arn:aws:s3:::logs", region: "us-east-1" }],
      }),
    );

    expect(outcome).toBe("done");
    expect(counts).toMatchObject({ fixed: 0 });

    const [logsRow] = await rows<{ status: string; verified_absent: boolean }>(
      "SELECT status, verified_absent FROM vendor_finding WHERE workspace_id = $1 AND id = $2",
      [logsFinding],
    );

    expect(logsRow).toEqual({ status: "open", verified_absent: false });
    expect(await events("vendor_finding.fix_verified")).toEqual([]);

    await drain();

    expect((await hubTasks(`signal:vendor_finding:${logsFinding}`))[0]?.status).toBe("open");
    expect(await proofs("E-DCH-01")).toEqual([]);
  });

  test("a full scan with an explicit PASS verifies the other bucket's fix with one proof; a person's close is closed for good", async () => {
    const { counts, scanId } = await scanWith(
      fixtureOutput({
        full: true,
        findings: [
          {
            checkId: BUCKET_CHECK,
            resourceUid: "arn:aws:s3:::invoices",
            severity: "critical",
            region: "us-east-1",
          },
        ],
        passes: [{ checkId: BUCKET_CHECK, resourceId: "arn:aws:s3:::logs", region: "us-east-1" }],
      }),
    );

    expect(counts).toMatchObject({ found: 0, fixed: 1 });

    const [logsRow] = await rows<{
      status: string;
      verified_absent: boolean;
      verified_scan_id: string;
    }>(
      "SELECT status, verified_absent, verified_scan_id FROM vendor_finding WHERE workspace_id = $1 AND id = $2",
      [logsFinding],
    );

    expect(logsRow).toEqual({
      status: "resolved",
      verified_absent: true,
      verified_scan_id: scanId,
    });
    expect((await events("vendor_finding.fix_verified")).map((event) => event.subject_id)).toEqual([
      logsFinding,
    ]);

    // The won't-fix bucket was seen again: closed for good, so it stays won't fix.
    const [bucket] = await rows<{ status: string }>(
      "SELECT status FROM vendor_finding WHERE workspace_id = $1 AND id = $2",
      [bucketFinding],
    );

    expect(bucket?.status).toBe("wont_fix");

    const [connection] = await rows<{ last_scan_at: Date | null; next_scan_at: Date }>(
      "SELECT last_scan_at, next_scan_at FROM connection WHERE workspace_id = $1 AND id = $2",
      [connectionId],
    );

    expect(connection?.next_scan_at.getTime()).toBeGreaterThan(nowMs() + 23 * 3_600_000);

    await drain();

    // The fix proves the link's item once, and the fix task closes.
    expect((await findingSignals(logsFinding))[0]).toMatchObject({
      scf_control_id: "DCH-01",
      outcome: "pass",
    });
    expect(await proofs("E-DCH-01")).toEqual([
      expect.objectContaining({
        origin_kind: "signal",
        revoked_at: null,
        summary: expect.stringContaining("A full scan on"),
      }),
    ]);
    expect(await hubTasks(`signal:vendor_finding:${logsFinding}`)).toEqual([]);
    expect(await control("DCH-01")).toMatchObject({ blocking_signals: 0, open_signals: 0 });

    // A second full scan that sees the same PASS writes no second proof.
    await scanWith(
      fixtureOutput({
        full: true,
        findings: [
          {
            checkId: BUCKET_CHECK,
            resourceUid: "arn:aws:s3:::invoices",
            severity: "critical",
            region: "us-east-1",
          },
        ],
        passes: [{ checkId: BUCKET_CHECK, resourceId: "arn:aws:s3:::logs", region: "us-east-1" }],
      }),
    );
    await drain();

    expect(await proofs("E-DCH-01")).toHaveLength(1);
  });

  test("the fix proof lasts a cadence from the verification; a scan that finds it again revokes it", async () => {
    const [finding] = await rows<{ verified_at: Date }>(
      "SELECT verified_at FROM vendor_finding WHERE workspace_id = $1 AND id = $2",
      [logsFinding],
    );

    const [proof] = await rows<{ collected_at: Date; valid_until: Date }>(
      `SELECT p.collected_at, p.valid_until FROM evidence_proof p
         JOIN evidence e ON e.id = p.evidence_id
        WHERE p.workspace_id = $1 AND e.code = 'E-DCH-01'`,
    );

    const verifiedAt = finding?.verified_at ?? new Date(0);
    const year = new Date(verifiedAt);

    // DCH-01's cadence is annual.
    year.setUTCMonth(year.getUTCMonth() + 12);

    expect(proof?.collected_at.getTime()).toBe(verifiedAt.getTime());
    expect(proof?.valid_until.getTime()).toBe(year.getTime());

    const { scanId } = await scanWith(
      fixtureOutput({
        full: true,
        findings: [
          {
            checkId: BUCKET_CHECK,
            resourceUid: "arn:aws:s3:::logs",
            severity: "critical",
            region: "us-east-1",
          },
        ],
      }),
    );

    await drain();

    expect(await proofs("E-DCH-01")).toEqual([
      expect.objectContaining({ revoked_at: expect.any(Date) }),
    ]);

    const [revoked] = await rows<{ revoked_reason: string }>(
      `SELECT p.revoked_reason FROM evidence_proof p JOIN evidence e ON e.id = p.evidence_id
        WHERE p.workspace_id = $1 AND e.code = 'E-DCH-01'`,
    );

    expect(revoked?.revoked_reason).toBe(`Found again by scan ${scanId}`);
  });

  test("a failed role assume sets Needs reconnect and opens one Reconnect task; a reconnect closes it", async () => {
    // The customer deleted the role: AWS refuses it.
    roles.length = 0;

    const first = await scanWith(fixtureOutput({ full: true }));

    expect(first.outcome).toBe("needs_reconnect");

    const [connection] = await rows<{ status: string; last_error: string }>(
      "SELECT status, last_error FROM connection WHERE workspace_id = $1 AND id = $2",
      [connectionId],
    );

    expect(connection?.status).toBe("needs_reconnect");
    expect(connection?.last_error).toContain("AWS refused the Comp AI role");
    expect(await events("vendor.connection_lost")).toEqual([
      {
        subject_id: vendorId,
        payload: { connectionId, integration: "aws", code: "assume_failed" },
      },
    ]);

    // No scan runs while it waits: neither the scheduler nor Scan now.
    expect(await ok(scans.dueConnections(new Date(nowMs() + 48 * 3_600_000), 50))).not.toContain(
      connectionId,
    );
    expect(await ok(core.start(connectionId, "manual"))).toBeNull();

    await drain();

    const reconnect = `connection:${connectionId}`;

    expect(await hubTasks(reconnect)).toEqual([
      expect.objectContaining({
        status: "open",
        assignee_user_id: owner.userId,
        title: "Reconnect AWS",
      }),
    ]);

    // The owner reconnects the same connection with a new role.
    const started = await ok(connections.start(asOwner, vendorId, { connection_id: connectionId }));

    if (started.kind !== "aws-role") throw new Error("Expected an aws-role start");

    const externalId =
      /"sts:ExternalId": "([A-Za-z0-9_-]+)"/.exec(started.cloudshell_script)?.[1] ?? "";

    roles.push({ arn: ROLE, externalId });

    const saved = await ok(
      connections.complete(asOwner, connectionId, { kind: "aws-role", role_arn: ROLE }),
    );

    expect(saved.connection_id).toBe(connectionId);

    await drain();

    expect(await hubTasks(reconnect)).toEqual([]);
    expect(await events("vendor.connection_lost")).toHaveLength(1);
  });

  test("a vendor with no integration has no Connect; its SOC 2 upload sets valid_until and creates its customer requirements", async () => {
    const t3 = createId(ID_PREFIXES.vendor);

    await ok(
      vendors.create(asOwner, {
        id: t3,
        name: "T3 Code",
        domain: "t3.codes",
        criticality: "high",
        owner_user_id: owner.userId,
      }),
    );

    const [vendor] = await rows<{ integration: string | null }>(
      "SELECT integration FROM vendor WHERE workspace_id = $1 AND id = $2",
      [t3],
    );

    expect(vendor?.integration).toBeNull();
    expect(await fails(connections.start(asOwner, t3, {}))).toMatchObject({ _tag: "Invalid" });

    const documentId = createId(ID_PREFIXES.vendor_document);

    // The upload records `vendor_document.added`; the hub reads the report.
    await ok(
      vendors.uploadDocument(asMember, t3, {
        id: documentId,
        kind: "soc2_type2",
        file: { filename: "report.txt", data: Buffer.from("SOC 2 report text").toString("base64") },
      }),
    );

    expect(await events("vendor_document.added")).toEqual([
      { subject_id: documentId, payload: { kind: "soc2_type2" } },
    ]);

    await drain();

    const [document] = await rows<{
      status: string;
      valid_until: Date;
      opinion: string;
      exception_count: number;
      scope_covers_service: string;
    }>(
      `SELECT status, valid_until, opinion, exception_count, scope_covers_service
         FROM vendor_document WHERE workspace_id = $1 AND id = $2`,
      [documentId],
    );

    expect(document).toMatchObject({
      status: "analyzed",
      opinion: "unqualified",
      exception_count: 1,
      scope_covers_service: "yes",
    });
    expect(document?.valid_until.toISOString()).toBe("2027-06-30T00:00:00.000Z");

    const requirements = await rows<{ id: string; status: string }>(
      "SELECT id, status FROM vendor_requirement WHERE workspace_id = $1 AND vendor_document_id = $2",
      [documentId],
    );

    expect(requirements.map((row) => row.status)).toEqual(["open", "open"]);
    expect(await events("vendor_document.analyzed")).toEqual([
      { subject_id: documentId, payload: { opinion: "unqualified", exceptions: "some" } },
    ]);

    const [risk] = await rows<{ source_kind: string }>(
      "SELECT source_kind FROM risk WHERE workspace_id = $1 AND source_id = $2",
      [documentId],
    );

    expect(risk?.source_kind).toBe("vendor_document");

    // Each open requirement asks a member to decide it: the owner of its linked control, else
    // the vendor owner.
    const texts = await rows<{ id: string; text: string }>(
      "SELECT id, text FROM vendor_requirement WHERE workspace_id = $1 AND vendor_document_id = $2",
      [documentId],
    );

    for (const requirement of texts) {
      const tenant = requirement.text.includes("tenant");

      // oxlint-disable-next-line no-await-in-loop -- one requirement after another.
      expect(await links(requirement.id)).toEqual(
        tenant ? [expect.objectContaining({ scf_control_id: "DCH-01", linked_by: "jev" })] : [],
      );
      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(await hubTasks(`vendor_requirement:${requirement.id}`)).toEqual([
        expect.objectContaining({
          status: "open",
          assignee_user_id: tenant ? member.userId : owner.userId,
        }),
      ]);
    }

    // A member links the other requirement to DCH-01 too: its task moves to the control's owner.
    const other = texts.find((requirement) => !requirement.text.includes("tenant"))?.id ?? "";

    await ok(
      findings.updateLinks(asOwner, {
        source_kind: "vendor_requirement",
        source_id: other,
        links: [{ scf_control_id: "DCH-01" }],
      }),
    );
    await drain();

    expect((await hubTasks(`vendor_requirement:${other}`))[0]?.assignee_user_id).toBe(
      member.userId,
    );

    // The vendor passes its review controls with a current, clean report.
    const reviewSignals = await rows<{ scf_control_id: string; outcome: string }>(
      `SELECT scf_control_id, outcome FROM control_signal
        WHERE workspace_id = $1 AND source_kind = 'vendor' AND source_id = $2
        ORDER BY scf_control_id`,
      [t3],
    );

    expect(reviewSignals.length).toBeGreaterThan(0);

    // A member's scope stays, and a second read adds no second requirement.
    await ok(documents.update(asMember, documentId, { scope_covers_service: "no" }));
    await ok(vendors.decideRequirement(asMember, requirements[0]?.id ?? "", "met"));
    await hub.recordNow([
      {
        workspaceId,
        type: "vendor_document.added",
        subjectId: documentId,
        payload: { kind: "soc2_type2" },
      },
    ]);
    await drain();

    const [again] = await rows<{ scope_covers_service: string }>(
      "SELECT scope_covers_service FROM vendor_document WHERE workspace_id = $1 AND id = $2",
      [documentId],
    );

    expect(again?.scope_covers_service).toBe("no");

    const after = await rows<{ status: string }>(
      "SELECT status FROM vendor_requirement WHERE workspace_id = $1 AND vendor_document_id = $2 ORDER BY status",
      [documentId],
    );

    expect(after.map((row) => row.status)).toEqual(["met", "open"]);
    expect(await events("vendor_requirement.decided")).toEqual([
      { subject_id: requirements[0]?.id ?? "", payload: { status: "met" } },
    ]);
    expect(await hubTasks(`vendor_requirement:${requirements[0]?.id}`)).toEqual([]);
    // The second read came from the cache, keyed by the document and its file.
    expect(reportRead).toHaveLength(1);
  });
});
