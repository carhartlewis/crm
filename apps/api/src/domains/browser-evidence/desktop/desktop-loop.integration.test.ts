import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { DesktopCaptureResult } from "@comp/core/api";
import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { Effect, Layer, ManagedRuntime } from "effect";
import { Pool } from "pg";
import { signinAssociatedData } from "../../browser-signins/browser-signins-rules.ts";
import { BrowserSignins } from "../../browser-signins/browser-signins.ts";
import { BrowserSigninsStore } from "../../browser-signins/browser-signins-store.ts";
import { pgBrowserSigninsStore } from "../../browser-signins/browser-signins-store-pg.ts";
import { ComplianceKit } from "../../compliance/compliance-kit.ts";
import type { ComplianceDeps } from "../../compliance/context-pg.ts";
import { createMemoryComplianceFiles } from "../../compliance/files-adapter.ts";
import { dropFixtures, seedWorkspace } from "../../compliance/fixtures-pg.ts";
import { createCredentialSealer } from "../../connections/credentials.ts";
import { Evidence } from "../../evidence/evidence.ts";
import { EvidenceStore } from "../../evidence/evidence-store.ts";
import type { BrowserCaptureRequest } from "../../workflows/engine/browser-capture.ts";
import { EvidenceCaptures } from "../captures/evidence-captures.ts";
import { EvidenceCapturesStore } from "../captures/evidence-captures-store.ts";
import { solidPng } from "../captures/png-fixture.ts";
import { TimestampAuthorityPort } from "../captures/timestamp-adapter.ts";
import { createFixturePageJudge, judged } from "../judge/page-judge-memory.ts";
import { PageJudgePort } from "../judge/page-judge-port.ts";
import { createFixtureCaptureRunner } from "../runner/browser-runner.ts";
import { CaptureRunnerPort } from "../runner/capture-runner-port.ts";
import { CaptureRuns } from "../step/capture-runs.ts";
import { CaptureStep } from "../step/capture-step.ts";
import { SigninNotifier } from "../step/signin-notifier.ts";
import { type CheckedInDevice, DesktopCaptures } from "./desktop-captures.ts";
import { DesktopJobStore } from "./desktop-jobs-store.ts";
import { pgDesktopJobs } from "./desktop-jobs-store-pg.ts";

/**
 * A desktop capture end to end on local Postgres (ADR 0058): the step of a sign-in that runs on
 * its owner's desktop writes a job and waits; the owner's device check-in hands the job out; the
 * app's answer is judged, stored as a capture and wakes the step; the step attaches the capture
 * as proof. Only the Electron window is left out: its answer is what the test posts. It runs only
 * when the database has the job table.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.desktop_capture_job') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no desktop job table");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();
const infraDb = infra ? createDb(infra) : null;

describe.skipIf(!infra)("a desktop capture on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null.
  const pool = infra as Pool;
  // SAFETY: as above.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_desktop_${run}`;

  const owner = {
    userId: `user_desk_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-desk-${run}@fixture.example`,
  };

  const evidenceId = createId(ID_PREFIXES.evidence);
  const signinId = createId(ID_PREFIXES.browser_signin);
  const personId = createId(ID_PREFIXES.person);
  const runId = `wfr_desk_${run}`;
  const resumed: string[] = [];
  const sealer = createCredentialSealer("x".repeat(32), "browser-signin");

  const deps: ComplianceDeps = {
    db,
    hub: { record: async () => {}, wake: () => {} },
    files: createMemoryComplianceFiles(),
    now: () => new Date(),
    newId: (prefix) => createId(prefix),
  };

  const runs = CaptureRuns.of({
    resumeSignin: () => Effect.void,
    resumeStep: (stepRun, nodeKey) =>
      Effect.sync(() => {
        resumed.push(`${stepRun}/${nodeKey}`);
      }),
  });

  const runner = createFixtureCaptureRunner([]);

  // The agent's judge: ready unless a test queues another verdict (ADR 0061).
  const judge = createFixturePageJudge();

  /** The step and the desktop jobs over the test database, as the API wires them. */
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(CaptureStep.layer, DesktopCaptures.layer).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          BrowserSignins.layer,
          EvidenceCaptures.layer,
          Evidence.layer,
          Layer.succeed(CaptureRunnerPort, runner),
          Layer.succeed(
            SigninNotifier,
            SigninNotifier.of({
              notifyLost: () => Effect.void,
              remindLost: () => Effect.void,
              notifyGaveUp: () => Effect.void,
            }),
          ),
          Layer.succeed(DesktopJobStore, pgDesktopJobs(pool)),
          Layer.succeed(PageJudgePort, judge),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(BrowserSigninsStore, pgBrowserSigninsStore(deps, createMemoryKv(), sealer)),
          EvidenceCapturesStore.layer,
          EvidenceStore.layer,
          Layer.succeed(TimestampAuthorityPort, { authority: null }),
          Layer.succeed(CaptureRuns, runs),
        ),
      ),
      Layer.provide(Layer.succeed(ComplianceKit, deps)),
    ),
  );

  const step = (input: BrowserCaptureRequest) =>
    runtime.runPromise(Effect.flatMap(CaptureStep, (service) => service.run(input)));

  const desktop = {
    jobsFor: (device: CheckedInDevice) =>
      runtime.runPromise(Effect.flatMap(DesktopCaptures, (service) => service.jobsFor(device))),
    complete: (device: CheckedInDevice, jobId: string, answer: DesktopCaptureResult) =>
      runtime.runPromise(
        Effect.flatMap(DesktopCaptures, (service) => service.complete(device, jobId, answer)),
      ),
  };

  const request = {
    workspaceId,
    runId,
    nodeKey: "capture",
    actsAs: owner.userId,
    runStartedAt: Date.now(),
    config: {
      signinId,
      evidenceId,
      url: "https://admin.google.com/ac/users",
      expectText: "Users",
      fullPage: true,
      summary: "Google Workspace user list",
    },
  };

  beforeAll(async () => {
    await seedWorkspace(pool, workspaceId, [owner]);
    await pool.query(
      `INSERT INTO evidence (id, workspace_id, code, name, frequency)
       VALUES ($1, $2, 'E-IAC-01', 'User list', 'quarterly')`,
      [evidenceId, workspaceId],
    );
    await pool.query(
      `INSERT INTO person (id, workspace_id, name, email, user_id) VALUES ($1, $2, 'Olive', $3, $4)`,
      [personId, workspaceId, owner.email, owner.userId],
    );
    await pool.query(
      `INSERT INTO browser_signin
         (id, workspace_id, owner_user_id, label, sites, signin_url, sealed, runner)
       VALUES ($1, $2, $3, 'Google Admin', '["google.com"]', 'https://admin.google.com/', $4, 'desktop')`,
      [
        signinId,
        workspaceId,
        owner.userId,
        await sealer.seal(signinAssociatedData(workspaceId, signinId), "[]"),
      ],
    );
  });

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId: "none",
      userIds: [owner.userId],
    });
    await runtime.dispose();
    await pool.end();
  });

  test("the step waits, the check-in hands the job out, the answer becomes the proof", async () => {
    // 1. The step writes the job and waits for the owner's desktop app; the runner never runs.
    expect(await step(request)).toMatchObject({ kind: "needs_login", reason: "desktop" });
    expect(runner.runs).toHaveLength(0);

    // 2. The owner's device check-in carries it, with the sign-in's sites.
    const device = { workspaceId, personId };
    const [job] = await desktop.jobsFor(device);

    expect(job).toMatchObject({
      url: "https://admin.google.com/ac/users",
      sites: ["google.com"],
      expect_text: "Users",
      full_page: true,
    });

    // 3. The app's answer: the page it saw.
    const answer: DesktopCaptureResult = {
      ok: true,
      png: solidPng(64, 48).toBase64(),
      url: "https://admin.google.com/ac/users",
      title: "Users - Admin Console",
      captured_at: new Date().toISOString(),
      viewport: { width: 1440, height: 900, device_scale: 2 },
      user_agent: "Chrome",
      text_sha256: "c".repeat(64),
      shows_expected: true,
      shows_account: true,
      reading: { text: "Users", labels: "Google Account: Olive" },
    };

    expect(await desktop.complete(device, job?.id ?? "", answer)).toEqual({ status: "done" });
    expect(resumed).toEqual([`${runId}/capture`]);
    expect(await desktop.jobsFor(device)).toEqual([]);

    // 4. The woken step attaches the stored capture as its proof.
    const done = await step(request);

    expect(done.kind).toBe("captured");

    const captureId = done.kind === "captured" ? done.output.capture_id : "";

    const stored = await pool.query<{
      origin_kind: string;
      origin_id: string;
      actor_user_id: string;
    }>("SELECT origin_kind, origin_id, actor_user_id FROM evidence_capture WHERE id = $1", [
      captureId,
    ]);

    expect(stored.rows[0]).toEqual({
      origin_kind: "workflow",
      origin_id: runId,
      actor_user_id: owner.userId,
    });

    const proof = await pool.query<{ capture_id: string; origin_kind: string }>(
      "SELECT capture_id, origin_kind FROM evidence_proof WHERE evidence_id = $1",
      [evidenceId],
    );

    expect(proof.rows).toEqual([{ capture_id: captureId, origin_kind: "workflow" }]);
  });

  test("judged signed out on the desktop: the sign-in is lost, and the next good capture restores it", async () => {
    const lostRun = `${runId}_lost`;

    await pool.query("UPDATE browser_signin SET status = 'active' WHERE id = $1", [signinId]);

    expect((await step({ ...request, runId: lostRun })).kind).toBe("needs_login");

    const device = { workspaceId, personId };
    const [job] = await desktop.jobsFor(device);

    judge.queue.push(judged("signed_out", "google.com asked to sign in."));

    expect(
      await desktop.complete(device, job?.id ?? "", {
        ok: true,
        png: solidPng(8, 8).toBase64(),
        url: "https://accounts.google.com/v3/signin/identifier",
        title: "Sign in",
        captured_at: new Date().toISOString(),
        viewport: { width: 1440, height: 900, device_scale: 1 },
        user_agent: "Chrome",
        text_sha256: null,
        shows_expected: false,
        shows_account: false,
        reading: { text: "Sign in to continue to Google Admin", labels: "" },
      }),
    ).toMatchObject({ status: "retry" });

    const signin = await pool.query<{ status: string }>(
      "SELECT status FROM browser_signin WHERE id = $1",
      [signinId],
    );

    expect(signin.rows[0]?.status).toBe("needs_login");

    // The job stays queued for the next check-in, which comes after the person signed in again.
    const [again] = await desktop.jobsFor(device);

    expect(again?.id).toBe(job?.id);

    expect(
      await desktop.complete(device, again?.id ?? "", {
        ok: true,
        png: solidPng(8, 8).toBase64(),
        url: "https://admin.google.com/ac/users",
        title: "Users",
        captured_at: new Date().toISOString(),
        viewport: { width: 1440, height: 900, device_scale: 1 },
        user_agent: "Chrome",
        text_sha256: null,
        shows_expected: true,
        shows_account: true,
      }),
    ).toEqual({ status: "done" });

    const restored = await pool.query<{ status: string }>(
      "SELECT status FROM browser_signin WHERE id = $1",
      [signinId],
    );

    expect(restored.rows[0]?.status).toBe("active");
    expect((await step({ ...request, runId: lostRun })).kind).toBe("captured");
  });
});
