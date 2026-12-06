import { describe, expect, test } from "bun:test";
import type { DesktopCaptureResult, DeviceCheckedIn } from "@comp/core/api";
import { Effect, Layer, References } from "effect";
import { StoreError } from "../../../platform/failures.ts";
import { BrowserSignins } from "../../browser-signins/browser-signins.ts";
import { EvidenceCaptures } from "../captures/evidence-captures.ts";
import type { CaptureInput, PageJudgement } from "../contracts.ts";
import { DesktopJobNotFound } from "../errors.ts";
import { createFixturePageJudge, judged } from "../judge/page-judge-memory.ts";
import { PageJudgePort } from "../judge/page-judge-port.ts";
import { CaptureRuns } from "../step/capture-runs.ts";
import { type CheckedInDevice, DesktopCaptures } from "./desktop-captures.ts";
import {
  type DesktopJob,
  DesktopJobStore,
  type DesktopJobStoreService,
} from "./desktop-jobs-store.ts";

const device = { workspaceId: "ws_1", personId: "psn_1" };

const pending: DesktopJob = {
  id: "dcj_1",
  workspaceId: "ws_1",
  signinId: "bsn_1",
  ownerUserId: "user_1",
  runId: "wfr_1",
  nodeKey: "capture",
  url: "https://admin.google.com/ac/users",
  expectText: "Users",
  account: "admin@acme.com",
  fullPage: true,
  status: "pending",
  failure: null,
  error: null,
  captureId: null,
};

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const seen = (patch: Partial<Extract<DesktopCaptureResult, { ok: true }>> = {}) =>
  ({
    ok: true,
    png: PNG.toBase64(),
    url: "https://admin.google.com/ac/users",
    title: "Users",
    captured_at: "2026-12-04T09:00:00.000Z",
    viewport: { width: 1440, height: 900, device_scale: 2 },
    user_agent: "Chrome",
    text_sha256: null,
    shows_expected: true,
    shows_account: true,
    reading: { text: "Users", labels: "Google Account: Admin (admin@acme.com)" },
    ...patch,
  }) satisfies DesktopCaptureResult;

/** What the store does wrong: the member lookup fails, or another answer beats this one. */
type Fault = "lookup-fails" | "raced";

function setup(
  job: DesktopJob = pending,
  member: string | null = "user_1",
  fault?: Fault,
  judgements: readonly PageJudgement[] = [],
) {
  const judge = createFixturePageJudge(judgements);
  const jobs = new Map([[job.id, job]]);
  const captures: CaptureInput[] = [];
  const lost: string[] = [];
  const working: string[] = [];
  const resumed: string[] = [];

  const store: DesktopJobStoreService = {
    ensure: () => Effect.succeed(job),
    forStep: () => Effect.succeed(job),
    get: (_ws, id) => Effect.sync(() => jobs.get(id) ?? null),
    pendingFor: () =>
      Effect.sync(() =>
        [...jobs.values()].flatMap((entry) =>
          entry.status === "pending"
            ? [Object.assign({ sites: ["google.com"], label: "google.com" }, entry)]
            : [],
        ),
      ),
    finish: (id, patch) =>
      Effect.sync(() => {
        const current = jobs.get(id);

        if (fault === "raced" || !current || current.status !== "pending") return false;

        jobs.set(id, { ...current, ...patch });

        return true;
      }),
    retry: () => Effect.void,
    memberOf: () =>
      fault === "lookup-fails"
        ? Effect.fail(new StoreError({ operation: "desktopJobs.memberOf", cause: "down" }))
        : Effect.succeed(member),
    sitesOf: () => Effect.succeed(["google.com"]),
    purposeOf: () => Effect.succeed("Users list: browser capture of admin.google.com"),
  };

  const layer = DesktopCaptures.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(DesktopJobStore, store),
        Layer.succeed(PageJudgePort, judge),
        Layer.mock(EvidenceCaptures, {
          create: (input: CaptureInput) =>
            Effect.sync(() => {
              captures.push(input);

              return {
                id: "cap_desktop",
                sha256: "a".repeat(64),
                stampedSha256: "b".repeat(64),
                capturedAt: input.facts.capturedAt,
                receivedAt: input.facts.capturedAt,
                timestamped: false,
              };
            }),
        }),
        Layer.mock(BrowserSignins, {
          markLost: (_ws: string, id: string) =>
            Effect.sync(() => {
              lost.push(id);
            }),
          markWorking: (_ws: string, id: string) =>
            Effect.sync(() => {
              working.push(id);
            }),
        }),
        Layer.mock(CaptureRuns, {
          resumeStep: (runId: string, nodeKey: string) =>
            Effect.sync(() => {
              resumed.push(`${runId}/${nodeKey}`);
            }),
        }),
      ),
    ),
  );

  const run = <A, E>(effect: Effect.Effect<A, E, DesktopCaptures>) =>
    Effect.runPromise(
      Effect.provide(effect, layer).pipe(Effect.provideService(References.MinimumLogLevel, "None")),
    );

  const desktop = {
    jobsFor: (checkedIn: CheckedInDevice) =>
      run(Effect.flatMap(DesktopCaptures, (service) => service.jobsFor(checkedIn))),
    withJobs: (checkedIn: CheckedInDevice, answer: DeviceCheckedIn) =>
      run(Effect.flatMap(DesktopCaptures, (service) => service.withJobs(checkedIn, answer))),
    complete: (checkedIn: CheckedInDevice, jobId: string, result: DesktopCaptureResult) =>
      run(Effect.flatMap(DesktopCaptures, (service) => service.complete(checkedIn, jobId, result))),
  };

  return { desktop, jobs, captures, lost, working, resumed, judge };
}

describe("desktop capture jobs (ADR 0058, 0061)", () => {
  test("the check-in carries the member's pending jobs with their sign-in's sites", async () => {
    const { desktop } = setup();

    expect(await desktop.jobsFor(device)).toEqual([
      {
        id: "dcj_1",
        url: "https://admin.google.com/ac/users",
        sites: ["google.com"],
        expect_text: "Users",
        account: "admin@acme.com",
        full_page: true,
        signin_id: "bsn_1",
        signin_label: "google.com",
      },
    ]);

    expect(await setup(pending, null).desktop.jobsFor(device)).toEqual([]);
  });

  test("the check-in answer carries the jobs only when there are some", async () => {
    const answer: DeviceCheckedIn = {
      device_id: "dev_1",
      status: "pass",
      checks: [],
      next_check_in_seconds: 3600,
      expected_checks: [],
    };

    expect(await setup().desktop.withJobs(device, answer)).toEqual({
      ...answer,
      capture_jobs: [expect.objectContaining({ id: "dcj_1", url: pending.url })],
    });
    expect(await setup(pending, null).desktop.withJobs(device, answer)).toEqual(answer);
  });

  test("a failed jobs lookup never fails the check-in", async () => {
    const answer: DeviceCheckedIn = {
      device_id: "dev_1",
      status: "pass",
      checks: [],
      next_check_in_seconds: 3600,
      expected_checks: [],
    };

    expect(await setup(pending, "user_1", "lookup-fails").desktop.withJobs(device, answer)).toEqual(
      answer,
    );
  });

  test("an answer that another one beat to the job is failed", async () => {
    const raced = setup(pending, "user_1", "raced");

    expect(await raced.desktop.complete(device, "dcj_1", seen())).toEqual({ status: "failed" });
    expect(raced.resumed).toEqual([]);
  });

  test("a good page is stored as the step's capture, and the step wakes", async () => {
    const env = setup();

    expect(await env.desktop.complete(device, "dcj_1", seen())).toEqual({ status: "done" });
    expect(env.jobs.get("dcj_1")).toMatchObject({ status: "done", captureId: "cap_desktop" });
    expect(env.captures[0]).toMatchObject({
      evidenceId: null,
      actor: { kind: "workflow", userId: "user_1", originId: "wfr_1", step: "capture" },
    });
    expect(env.captures[0]?.png).toEqual(PNG);
    expect(env.resumed).toEqual(["wfr_1/capture"]);
    // A capture that worked shows the sign-in works (again).
    expect(env.working).toEqual(["bsn_1"]);

    // The same answer again changes nothing.
    expect(await env.desktop.complete(device, "dcj_1", seen())).toEqual({ status: "done" });
    expect(env.captures).toHaveLength(1);
  });

  test("the agent judges the page with its reading, the step's account and its purpose", async () => {
    const env = setup();

    await env.desktop.complete(device, "dcj_1", seen());

    expect(env.judge.requests[0]).toEqual({
      url: "https://admin.google.com/ac/users",
      title: "Users",
      sites: ["google.com"],
      account: "admin@acme.com",
      purpose: "Users list: browser capture of admin.google.com",
      expect_text: "Users",
      reading: { text: "Users", labels: "Google Account: Admin (admin@acme.com)" },
    });
  });

  test("a page that needs a sign-in loses the sign-in and keeps the job queued", async () => {
    for (const verdict of ["signed_out", "verify_identity", "wrong_account"] as const) {
      const env = setup(pending, "user_1", undefined, [judged(verdict)]);

      // oxlint-disable-next-line no-await-in-loop -- one verdict after another.
      expect(await env.desktop.complete(device, "dcj_1", seen())).toEqual({
        status: "retry",
        reason: "signin",
      });
      // The job stays queued: the app runs it again, at once when the person signs in.
      expect(env.jobs.get("dcj_1")).toMatchObject({ status: "pending", failure: null });
      expect(env.lost).toEqual(["bsn_1"]);
      expect(env.resumed).toEqual([]);
    }
  });

  test("a page the agent could not judge keeps the job queued, and loses no sign-in", async () => {
    const env = setup(pending, "user_1", undefined, [
      { kind: "unavailable", message: "No answer." },
    ]);

    expect(await env.desktop.complete(device, "dcj_1", seen())).toEqual({
      status: "retry",
      reason: "judge",
    });
    expect(env.jobs.get("dcj_1")).toMatchObject({ status: "pending" });
    expect(env.lost).toEqual([]);
    expect(env.captures).toEqual([]);
  });

  test("a changed page and a page that did not open fail the job, and wake the step", async () => {
    const stale = setup(pending, "user_1", undefined, [judged("changed", "The page changed.")]);

    expect(await stale.desktop.complete(device, "dcj_1", seen())).toEqual({ status: "failed" });
    expect(stale.jobs.get("dcj_1")).toMatchObject({
      status: "failed",
      failure: "recipe_stale",
      error: "The page changed.",
    });
    expect(stale.lost).toEqual([]);
    expect(stale.resumed).toEqual(["wfr_1/capture"]);

    const broken = setup();

    await broken.desktop.complete(device, "dcj_1", { ok: false, stage: "open", error: "timeout" });

    expect(broken.jobs.get("dcj_1")).toMatchObject({ status: "failed", failure: "page_failed" });
    // A page that never opened is not worth a judgement.
    expect(broken.judge.requests).toEqual([]);
  });

  test("an app from before the reading is judged from the page's address and title", async () => {
    const { reading: _, ...old } = seen();
    const env = setup();

    await env.desktop.complete(device, "dcj_1", old);

    expect(env.judge.requests[0]?.reading).toEqual({ text: "", labels: "" });
  });

  test("another member's device, or an unknown job, is not found", async () => {
    await expect(
      setup(pending, "user_2").desktop.complete(device, "dcj_1", seen()),
    ).rejects.toBeInstanceOf(DesktopJobNotFound);
    await expect(setup().desktop.complete(device, "dcj_x", seen())).rejects.toBeInstanceOf(
      DesktopJobNotFound,
    );
  });
});
