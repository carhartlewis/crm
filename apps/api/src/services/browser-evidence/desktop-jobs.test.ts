import { describe, expect, test } from "bun:test";
import type { DesktopCaptureResult } from "@comp/core/api";
import type { CaptureInput, PageJudgement } from "./contracts.ts";
import {
  type DesktopJob,
  DesktopJobNotFound,
  type DesktopJobStore,
  makeDesktopCaptures,
} from "./desktop-jobs.ts";
import { createFixturePageJudge, judged } from "./page-judge.ts";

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

function setup(
  job: DesktopJob = pending,
  member: string | null = "user_1",
  judgements: readonly PageJudgement[] = [],
) {
  const judge = createFixturePageJudge(judgements);
  const jobs = new Map([[job.id, job]]);
  const captures: CaptureInput[] = [];
  const lost: string[] = [];
  const working: string[] = [];
  const resumed: string[] = [];

  const store: DesktopJobStore = {
    ensure: async () => job,
    forStep: async () => job,
    get: async (_ws, id) => jobs.get(id) ?? null,
    pendingFor: async () =>
      [...jobs.values()].flatMap((entry) =>
        entry.status === "pending"
          ? [Object.assign({ sites: ["google.com"], label: "google.com" }, entry)]
          : [],
      ),
    finish: async (id, patch) => {
      const current = jobs.get(id);

      if (!current || current.status !== "pending") return false;

      jobs.set(id, { ...current, ...patch });

      return true;
    },
    retry: async () => undefined,
    memberOf: async () => member,
    sitesOf: async () => ["google.com"],
    purposeOf: async () => "Users list: browser capture of admin.google.com",
  };

  const desktop = makeDesktopCaptures({
    jobs: store,
    judge,
    captures: {
      create: async (input) => {
        captures.push(input);

        return {
          id: "cap_desktop",
          sha256: "a".repeat(64),
          stampedSha256: "b".repeat(64),
          capturedAt: input.facts.capturedAt,
          receivedAt: input.facts.capturedAt,
          timestamped: false,
        };
      },
    },
    vault: {
      markLost: async (_ws, id) => {
        lost.push(id);
      },
      markWorking: async (_ws, id) => {
        working.push(id);
      },
    },
    runs: {
      resumeStep: async (runId, nodeKey) => {
        resumed.push(`${runId}/${nodeKey}`);
      },
    },
  });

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
      const env = setup(pending, "user_1", [judged(verdict)]);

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
    const env = setup(pending, "user_1", [{ kind: "unavailable", message: "No answer." }]);

    expect(await env.desktop.complete(device, "dcj_1", seen())).toEqual({
      status: "retry",
      reason: "judge",
    });
    expect(env.jobs.get("dcj_1")).toMatchObject({ status: "pending" });
    expect(env.lost).toEqual([]);
    expect(env.captures).toEqual([]);
  });

  test("a changed page and a page that did not open fail the job, and wake the step", async () => {
    const stale = setup(pending, "user_1", [judged("changed", "The page changed.")]);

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
