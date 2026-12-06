import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { DesktopCaptureResult } from "@comp/core/api";
import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { Effect, Exit } from "effect";
import { Pool } from "pg";
import { makeBrowserSignins, signinAssociatedData } from "../browser-signins.ts";
import type { ComplianceDeps } from "../compliance/context.ts";
import { createMemoryComplianceFiles } from "../compliance/files.ts";
import { dropFixtures, seedWorkspace } from "../compliance/fixtures.ts";
import { createCredentialSealer } from "../credentials.ts";
import { makeEvidence } from "../Evidence.ts";
import { makeEvidenceCaptures } from "../evidence-captures.ts";
import { createFixtureCaptureRunner } from "./browser-runner.ts";
import { makeBrowserCaptureStep } from "./capture-step.ts";
import { makeDesktopCaptures, pgDesktopJobs } from "./desktop-jobs.ts";
import { createFixturePageJudge, judged } from "./page-judge.ts";
import { solidPng } from "./png-fixture.ts";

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

  const runs = {
    resumeSignin: async () => undefined,
    resumeStep: async (stepRun: string, nodeKey: string) => {
      resumed.push(`${stepRun}/${nodeKey}`);
    },
  };

  const vault = makeBrowserSignins({ ...deps, kv: createMemoryKv(), sealer, captureRuns: runs });
  const captures = makeEvidenceCaptures({ ...deps, tsa: null, log: () => undefined });
  const evidence = makeEvidence(deps);
  const jobs = pgDesktopJobs(pool);
  const runner = createFixtureCaptureRunner([]);

  const step = makeBrowserCaptureStep({
    vault,
    runner,
    captures,
    addProof: async (input) => {
      const added = await Effect.runPromiseExit(
        evidence.addProof(
          { userId: input.userId, activeWorkspaceId: input.workspaceId },
          input.evidenceId,
          { id: input.proofId, summary: input.summary, capture_id: input.captureId },
          "workflow",
        ),
      );

      if (Exit.isFailure(added)) throw new Error("The proof was refused.");
    },
    newProofId: () => createId(ID_PREFIXES.evidence_proof),
    now: Date.now,
    desktop: jobs,
  });

  // The agent's judge: ready unless a test queues another verdict (ADR 0061).
  const judge = createFixturePageJudge();
  const desktop = makeDesktopCaptures({ jobs, captures, vault, runs, judge });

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
