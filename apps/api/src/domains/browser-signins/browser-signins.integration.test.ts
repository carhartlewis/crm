import { afterAll, describe, expect, test } from "bun:test";
import type { BrowserCookie } from "@comp/core/evidence-capture";
import { createDb } from "@comp/core/db";
import { DEDUPE_KEYS } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { Pool } from "pg";
import { CaptureRuns } from "../browser-evidence/step/capture-runs.ts";
import type { DesktopJob, NewDesktopJob } from "../browser-evidence/desktop/desktop-jobs-store.ts";
import { pgDesktopJobs } from "../browser-evidence/desktop/desktop-jobs-store-pg.ts";
import type { HubRecordInput } from "../hub/hub-store.ts";
import { signinAssociatedData } from "./browser-signins-rules.ts";
import { BrowserSignins, type BrowserSigninsService } from "./browser-signins.ts";
import { BrowserSigninsStore } from "./browser-signins-store.ts";
import { pgBrowserSigninsStore } from "./browser-signins-store-pg.ts";
import type { ComplianceDeps } from "../compliance/context-pg.ts";
import { createMemoryComplianceFiles } from "../compliance/files-adapter.ts";
import { seedWorkspace } from "../compliance/fixtures-pg.ts";
import { createCredentialSealer } from "../connections/credentials.ts";

/**
 * Browser sign-ins on local Postgres (ADR 0058): an owner starts a save, the desktop app sends the
 * cookies with the code once, only the site's cookies are sealed and the sealed value opens only
 * for its own sign-in. A lost sign-in records one `browser_signin.lost`; saving it again restores
 * it, records `.restored` and resumes its waiting captures. Members can't start a save. It skips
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
      "SELECT to_regclass('public.browser_signin') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no browser_signin table");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

// The suite body runs even when it is skipped, so the client exists only with a pool.
const infraDb = infra ? createDb(infra) : null;

const cookie = (domain: string, name: string): BrowserCookie => ({
  name,
  value: `value-of-${name}`,
  domain,
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
});

describe.skipIf(!infra)("browser sign-ins on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_fixture_signins_${run}`;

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

  const asOwner = { userId: owner.userId, activeWorkspaceId: workspaceId };
  const asMember = { userId: member.userId, activeWorkspaceId: workspaceId };
  const clock = new Date("2026-12-03T12:00:00.000Z");
  const recorded: HubRecordInput[] = [];
  const resumed: string[] = [];
  const sealer = createCredentialSealer("x".repeat(32), "browser-signin");

  const deps: ComplianceDeps = {
    db,
    hub: {
      record: async (_tx, event) => {
        recorded.push(event);
      },
      wake: () => {},
    },
    files: createMemoryComplianceFiles(),
    now: () => clock,
    newId: (prefix) => createId(prefix),
  };

  /** The service over the test database, on a test clock at `clock`. */
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      BrowserSignins.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              BrowserSigninsStore,
              pgBrowserSigninsStore(
                deps,
                createMemoryKv(() => clock.getTime()),
                sealer,
              ),
            ),
            Layer.succeed(
              CaptureRuns,
              CaptureRuns.of({
                resumeSignin: (workspace, id) =>
                  Effect.sync(() => {
                    resumed.push(`${workspace}:${id}`);
                  }),
                resumeStep: () => Effect.void,
              }),
            ),
          ),
        ),
      ),
      TestClock.layer(),
    ),
  );

  /** Runs one call of the service at `clock`. */
  const ok = <A, E>(call: (service: BrowserSigninsService) => Effect.Effect<A, E>) =>
    runtime.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(clock.getTime());

        return yield* call(yield* BrowserSignins);
      }),
    );

  const exitOf = <A, E>(call: (service: BrowserSigninsService) => Effect.Effect<A, E>) =>
    runtime.runPromise(Effect.exit(Effect.flatMap(BrowserSignins, call)));

  const signins = {
    startSave:
      (...args: Parameters<BrowserSigninsService["startSave"]>) =>
      (service: BrowserSigninsService) =>
        service.startSave(...args),
    save:
      (...args: Parameters<BrowserSigninsService["save"]>) =>
      (service: BrowserSigninsService) =>
        service.save(...args),
    remove:
      (...args: Parameters<BrowserSigninsService["remove"]>) =>
      (service: BrowserSigninsService) =>
        service.remove(...args),
    setRunner:
      (...args: Parameters<BrowserSigninsService["setRunner"]>) =>
      (service: BrowserSigninsService) =>
        service.setRunner(...args),
    open: (workspace: string, id: string) => ok((service) => service.open(workspace, id)),
    saveRotated: (workspace: string, id: string, cookies: readonly BrowserCookie[]) =>
      ok((service) => service.saveRotated(workspace, id, cookies)),
    markLost: (workspace: string, id: string) => ok((service) => service.markLost(workspace, id)),
    useDesktop: (workspace: string, id: string) =>
      ok((service) => service.useDesktop(workspace, id)),
    forSchedule: (input: Parameters<BrowserSigninsService["forSchedule"]>[0]) =>
      ok((service) => service.forSchedule(input)),
  };

  /** The desktop job store, one call at a time. */
  const pgJobs = pgDesktopJobs(pool);

  const jobs = {
    ensure: (input: NewDesktopJob) => Effect.runPromise(pgJobs.ensure(input)),
    forStep: (runId: string, nodeKey: string) => Effect.runPromise(pgJobs.forStep(runId, nodeKey)),
    get: (workspace: string, id: string) => Effect.runPromise(pgJobs.get(workspace, id)),
    pendingFor: (workspace: string, userId: string) =>
      Effect.runPromise(pgJobs.pendingFor(workspace, userId)),
    finish: (id: string, patch: Pick<DesktopJob, "status" | "failure" | "error" | "captureId">) =>
      Effect.runPromise(pgJobs.finish(id, patch)),
    retry: (id: string) => Effect.runPromise(pgJobs.retry(id)),
    memberOf: (workspace: string, personId: string) =>
      Effect.runPromise(pgJobs.memberOf(workspace, personId)),
    sitesOf: (id: string) => Effect.runPromise(pgJobs.sitesOf(id)),
  };

  let signinId = "";

  afterAll(async () => {
    await pool.query("DELETE FROM workspace WHERE id = $1", [workspaceId]);
    await pool.query('DELETE FROM "user" WHERE id = ANY($1)', [[owner.userId, member.userId]]);
    await runtime.dispose();
    await pool.end();
  });

  test("an owner saves the site's cookies once, sealed for that sign-in only", async () => {
    await seedWorkspace(pool, workspaceId, [owner, member]);

    const start = await ok(
      signins.startSave(asOwner, {
        label: "Google Admin",
        signin_url: "https://admin.google.com/ac/users",
        account: "admin@acme.example",
      }),
    );

    expect(start.site).toBe("google.com");
    expect(start.code.startsWith("bsc1_")).toBe(true);

    const saved = await ok(
      signins.save({
        code: start.code,
        url: "https://admin.google.com/ac/users",
        cookies: [
          cookie(".google.com", "SID"),
          cookie("admin.google.com", "OSID"),
          cookie(".evil.example", "STOLEN"),
        ],
      }),
    );

    signinId = saved.id;
    expect(saved.id.startsWith("bsn_")).toBe(true);

    const again = await exitOf(
      signins.save({ code: start.code, url: "https://admin.google.com/", cookies: [] }),
    );

    expect(Exit.isFailure(again)).toBe(true);

    const row = (await pool.query("SELECT * FROM browser_signin WHERE id = $1", [saved.id]))
      .rows[0];

    expect(row.status).toBe("active");
    expect(row.owner_user_id).toBe(owner.userId);
    expect(row.sites).toEqual(["google.com"]);
    expect(row.sealed).not.toContain("value-of-SID");

    const opened = await signins.open(workspaceId, saved.id);

    expect(opened?.cookies.map((entry) => entry.name).toSorted()).toEqual(["OSID", "SID"]);

    await expect(
      sealer.open(signinAssociatedData(workspaceId, "bsn_other"), row.sealed),
    ).rejects.toThrow();
  });

  test("a member can't start a save", async () => {
    const exit = await exitOf(
      signins.startSave(asMember, { label: "Mine", signin_url: "https://admin.google.com" }),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("cookies from another site are refused", async () => {
    const start = await ok(
      signins.startSave(asOwner, { label: "GitHub", signin_url: "https://github.com/login" }),
    );

    const exit = await exitOf(
      signins.save({
        code: start.code,
        url: "https://github.com/settings",
        cookies: [cookie(".google.com", "SID")],
      }),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("a lost sign-in records one event; saving it again restores and resumes it", async () => {
    await signins.markLost(workspaceId, signinId);
    await signins.markLost(workspaceId, signinId);

    const lost = recorded.filter((event) => event.type === "browser_signin.lost");

    expect(lost).toHaveLength(1);
    expect(lost[0]?.dedupeKey).toBe(DEDUPE_KEYS.signinLost(signinId, clock));

    const start = await ok(
      signins.startSave(asOwner, {
        label: "Google Admin",
        signin_url: "https://accounts.google.com/",
        signin_id: signinId,
      }),
    );

    await ok(
      signins.save({
        code: start.code,
        url: "https://admin.google.com/ac/users",
        cookies: [cookie(".google.com", "SID")],
      }),
    );

    const row = (await pool.query("SELECT status FROM browser_signin WHERE id = $1", [signinId]))
      .rows[0];

    expect(row.status).toBe("active");
    expect(recorded.filter((event) => event.type === "browser_signin.restored")).toHaveLength(1);
    expect(resumed).toEqual([`${workspaceId}:${signinId}`]);
  });

  test("a reminder touches a sign-in that still needs one, and leaves a working one alone", async () => {
    const updatedAt = async () =>
      (
        await pool.query<{ updated_at: Date }>(
          "SELECT updated_at FROM browser_signin WHERE id = $1",
          [signinId],
        )
      ).rows[0]?.updated_at.getTime();

    /** Reminds the owner of the sign-in at `at`. */
    const remindAt = (at: number) =>
      runtime.runPromise(
        Effect.gen(function* () {
          yield* TestClock.setTime(at);
          yield* (yield* BrowserSignins).remind(workspaceId, signinId);
        }),
      );

    const working = await updatedAt();

    await remindAt(clock.getTime() + 3_600_000);

    expect(await updatedAt()).toBe(working);

    await signins.markLost(workspaceId, signinId);
    await remindAt(clock.getTime() + 3_600_000);

    expect(await updatedAt()).toBe(clock.getTime() + 3_600_000);

    // The next tests use a working sign-in.
    await pool.query("UPDATE browser_signin SET status = 'active' WHERE id = $1", [signinId]);
  });

  test("rotated cookies are sealed back, and only the site's", async () => {
    await signins.saveRotated(workspaceId, signinId, [
      cookie(".google.com", "NEW"),
      cookie(".evil.example", "STOLEN"),
    ]);

    const opened = await signins.open(workspaceId, signinId);

    expect(opened?.cookies.map((entry) => entry.name)).toEqual(["NEW"]);
  });

  test("owners and admins choose where its captures run; a run marks it used", async () => {
    expect((await signins.open(workspaceId, signinId))?.runner).toBe("sandbox");
    // Rotated cookies above recorded a use, so it is no longer fresh.
    expect((await signins.open(workspaceId, signinId))?.fresh).toBe(false);

    await expect(ok(signins.setRunner(asMember, signinId, "desktop"))).rejects.toThrow();

    await ok(signins.setRunner(asOwner, signinId, "desktop"));

    expect((await signins.open(workspaceId, signinId))?.runner).toBe("desktop");

    await ok(signins.setRunner(asOwner, signinId, "sandbox"));
    await signins.useDesktop(workspaceId, signinId);

    expect((await signins.open(workspaceId, signinId))?.runner).toBe("desktop");
  });

  test("desktop capture jobs: one per step run, handed to their owner's devices", async () => {
    const personId = createId(ID_PREFIXES.person);

    await pool.query(
      `INSERT INTO person (id, workspace_id, name, email, user_id) VALUES ($1, $2, 'Olive', $3, $4)`,
      [personId, workspaceId, owner.email, owner.userId],
    );

    const input = {
      workspaceId,
      signinId,
      ownerUserId: owner.userId,
      runId: `wfr_jobs_${run}`,
      nodeKey: "capture",
      url: "https://admin.google.com/ac/users",
      expectText: "Users",
      account: null,
      fullPage: true,
    };

    const job = await jobs.ensure(input);

    expect((await jobs.ensure(input)).id).toBe(job.id);
    expect(await jobs.forStep(input.runId, "capture")).toMatchObject({
      id: job.id,
      status: "pending",
    });
    expect(await jobs.memberOf(workspaceId, personId)).toBe(owner.userId);
    expect(await jobs.sitesOf(signinId)).toEqual(["google.com"]);
    expect((await jobs.pendingFor(workspaceId, owner.userId)).map((entry) => entry.id)).toEqual([
      job.id,
    ]);
    expect(await jobs.pendingFor(workspaceId, member.userId)).toEqual([]);

    expect(
      await jobs.finish(job.id, {
        status: "failed",
        failure: "signin_lost",
        error: "Asked to sign in.",
        captureId: null,
      }),
    ).toBe(true);
    expect(
      await jobs.finish(job.id, { status: "done", failure: null, error: null, captureId: null }),
    ).toBe(false);
    expect(await jobs.pendingFor(workspaceId, owner.userId)).toEqual([]);

    await jobs.retry(job.id);

    expect(await jobs.get(workspaceId, job.id)).toMatchObject({ status: "pending", failure: null });
  });

  test("scheduling makes the member's own sign-in, run in their desktop app", async () => {
    const id = await signins.forSchedule({
      workspaceId,
      userId: member.userId,
      site: "okta.com",
      signinUrl: "https://acme.okta.com/admin/users",
    });

    expect(await signins.open(workspaceId, id)).toMatchObject({
      ownerUserId: member.userId,
      label: "okta.com",
      sites: ["okta.com"],
      status: "active",
      runner: "desktop",
      fresh: true,
      cookies: [],
    });
  });

  test("an owner removes it, which records `browser_signin.removed`", async () => {
    await ok(signins.remove(asOwner, signinId));

    expect(await signins.open(workspaceId, signinId)).toBeNull();
    expect(recorded.some((event) => event.type === "browser_signin.removed")).toBe(true);
  });

  test("a sign-in whose owner left the workspace pauses when it is next opened", async () => {
    const leftId = createId(ID_PREFIXES.browser_signin);

    await pool.query(
      `INSERT INTO browser_signin (id, workspace_id, owner_user_id, label, sites, signin_url, sealed)
       VALUES ($1, $2, $3, 'Pat Google', '["google.com"]', 'https://admin.google.com/', $4)`,
      [
        leftId,
        workspaceId,
        member.userId,
        await sealer.seal(
          signinAssociatedData(workspaceId, leftId),
          JSON.stringify([cookie(".google.com", "SID")]),
        ),
      ],
    );

    expect((await signins.open(workspaceId, leftId))?.status).toBe("active");

    // Leaving on their own calls no removal hook; the next use pauses it.
    await pool.query('DELETE FROM member WHERE "organizationId" = $1 AND "userId" = $2', [
      workspaceId,
      member.userId,
    ]);

    expect((await signins.open(workspaceId, leftId))?.status).toBe("paused");

    const stored = await pool.query("SELECT status FROM browser_signin WHERE id = $1", [leftId]);

    expect(stored.rows[0]?.status).toBe("paused");
  });

  test("ids are record ids", () => {
    expect(createId(ID_PREFIXES.browser_signin).startsWith("bsn_")).toBe(true);
  });
});
