import { describe, expect, test } from "bun:test";
import type { BrowserCookie, CaptureFacts } from "@comp/core/evidence-capture";
import { createFixtureCaptureRunner } from "./browser-runner.ts";
import {
  type CaptureStepDeps,
  JUDGE_RECHECK_MS,
  makeBrowserCaptureStep,
  SIGNIN_RECHECK_MS,
  SIGNIN_WAIT_MAX_MS,
} from "./capture-step.ts";
import type { CaptureInput, CaptureRunOutcome, OpenedSignin, SigninVault } from "./contracts.ts";
import type { DesktopJob, DesktopJobStore, NewDesktopJob } from "./desktop-jobs.ts";

const NOW = Date.parse("2026-12-04T09:00:00Z");

const cookie: BrowserCookie = {
  name: "SID",
  value: "v",
  domain: ".google.com",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
};

const facts: CaptureFacts = {
  url: "https://admin.google.com/ac/users",
  title: "Users",
  capturedAt: "2026-12-04T09:00:01.000Z",
  fullPage: true,
  viewport: { width: 1440, height: 900, deviceScale: 1 },
  userAgent: "Chrome",
  textSha256: null,
};

const signin = (patch: Partial<OpenedSignin> = {}): OpenedSignin => ({
  id: "bsn_1",
  workspaceId: "ws_1",
  ownerUserId: "user_1",
  label: "Google Admin",
  sites: ["google.com"],
  account: "admin@acme.com",
  status: "active",
  runner: "sandbox",
  fresh: false,
  cookies: [cookie],
  ...patch,
});

/** A desktop job as the store holds it. */
const jobOf = (input: NewDesktopJob, patch: Partial<DesktopJob> = {}): DesktopJob => ({
  ...input,
  id: "dcj_1",
  status: "pending",
  failure: null,
  error: null,
  captureId: null,
  ...patch,
});

function setup(options: {
  readonly signin?: OpenedSignin | null;
  readonly outcomes?: readonly CaptureRunOutcome[];
  readonly proofError?: string;
  /** A job the desktop store already holds for the step. */
  readonly job?: Partial<DesktopJob>;
  /** No desktop store, as on a server that can't hand jobs to desktop apps. */
  readonly noDesktop?: boolean;
}) {
  const lost: string[] = [];
  const moved: string[] = [];
  const jobs = new Map<string, DesktopJob>();
  const retried: string[] = [];
  const notified: string[] = [];
  const reminded: string[] = [];
  const gaveUp: string[] = [];
  const rotated: (readonly BrowserCookie[])[] = [];
  const captures: CaptureInput[] = [];
  const proofs: { evidenceId: string; captureId: string; userId: string }[] = [];
  const runner = createFixtureCaptureRunner(options.outcomes ?? []);

  const vault: SigninVault = {
    open: async () => (options.signin === undefined ? signin() : options.signin),
    saveRotated: async (_ws, _id, cookies) => {
      rotated.push(cookies);
    },
    markLost: async (_ws, id) => {
      lost.push(id);
    },
    markWorking: async () => undefined,
    remind: async () => undefined,
    useDesktop: async (_ws, id) => {
      moved.push(id);
    },
  };

  const desktop: Pick<DesktopJobStore, "ensure" | "forStep" | "retry" | "finish"> = {
    ensure: async (input) => {
      const job = jobs.get(`${input.runId}/${input.nodeKey}`) ?? jobOf(input);

      jobs.set(`${input.runId}/${input.nodeKey}`, job);

      return job;
    },
    forStep: async (runId, nodeKey) => jobs.get(`${runId}/${nodeKey}`) ?? null,
    retry: async (id) => {
      retried.push(id);
    },
    finish: async (id, patch) => {
      for (const [key, job] of jobs)
        if (job.id === id && job.status === "pending") jobs.set(key, { ...job, ...patch });

      return true;
    },
  };

  const deps: CaptureStepDeps = {
    vault,
    runner,
    captures: {
      create: async (input) => {
        captures.push(input);

        return {
          id: "cap_1",
          sha256: "a".repeat(64),
          stampedSha256: "b".repeat(64),
          capturedAt: input.facts.capturedAt,
          receivedAt: "2026-12-04T09:00:02.000Z",
          timestamped: false,
        };
      },
    },
    addProof: async (input) => {
      if (options.proofError) throw new Error(options.proofError);
      proofs.push(input);
    },
    newProofId: () => "prf_1",
    now: () => NOW,
    notifyLost: async (opened) => {
      notified.push(opened.id);
    },
    remindLost: async (opened) => {
      reminded.push(opened.id);
    },
    notifyGaveUp: async (opened, runId) => {
      gaveUp.push(`${opened.id}/${runId}`);
    },
  };

  const step = makeBrowserCaptureStep(options.noDesktop ? deps : { ...deps, desktop });

  const request = {
    workspaceId: "ws_1",
    runId: "wfr_1",
    nodeKey: "capture",
    actsAs: "user_1",
    runStartedAt: NOW - 3_600_000,
    config: {
      signinId: "bsn_1",
      evidenceId: "evd_1",
      url: "https://admin.google.com/ac/users",
      expectText: "Users",
      account: "admin@acme.com",
      fullPage: true,
      summary: "Google Workspace user list",
    },
  };

  if (options.job)
    jobs.set(
      "wfr_1/capture",
      jobOf(
        {
          workspaceId: "ws_1",
          signinId: "bsn_1",
          ownerUserId: "user_1",
          runId: "wfr_1",
          nodeKey: "capture",
          url: request.config.url,
          expectText: "Users",
          account: "admin@acme.com",
          fullPage: true,
        },
        options.job,
      ),
    );

  return {
    step,
    request,
    runner,
    lost,
    notified,
    reminded,
    gaveUp,
    rotated,
    captures,
    proofs,
    moved,
    jobs,
    retried,
  };
}

const captured: CaptureRunOutcome = {
  ok: true,
  png: new Uint8Array([1]),
  facts,
  cookies: [cookie],
};

describe("browser capture step", () => {
  test("captures, seals the cookies back and adds proof as the member", async () => {
    const { step, request, runner, rotated, captures, proofs } = setup({ outcomes: [captured] });

    const result = await step(request);

    expect(result).toMatchObject({
      kind: "captured",
      output: { capture_id: "cap_1", proof_id: "prf_1", url: facts.url },
    });
    expect(runner.runs[0]).toMatchObject({ sites: ["google.com"], expectText: "Users" });
    expect(rotated).toHaveLength(1);
    expect(captures[0]?.actor).toEqual({
      kind: "workflow",
      userId: "user_1",
      originId: "wfr_1",
      step: "capture",
    });
    expect(proofs[0]).toMatchObject({ evidenceId: "evd_1", captureId: "cap_1", userId: "user_1" });
  });

  test("one capture becomes the proof of every item the page proves", async () => {
    const { step, request, captures, proofs } = setup({ outcomes: [captured] });

    const result = await step({
      ...request,
      config: { ...request.config, alsoEvidenceIds: ["evd_2", "evd_3"] },
    });

    expect(result.kind).toBe("captured");
    // A capture for several items names none, so each can take it as proof.
    expect(captures[0]?.evidenceId).toBeNull();
    expect(proofs.map((proof) => [proof.evidenceId, proof.captureId])).toEqual([
      ["evd_1", "cap_1"],
      ["evd_2", "cap_1"],
      ["evd_3", "cap_1"],
    ]);
  });

  test("a lost sign-in is marked once and the step waits for it", async () => {
    const { step, request, lost, notified } = setup({
      outcomes: [{ ok: false, failure: "signin_lost", message: "The page asked to sign in." }],
    });

    const result = await step(request);

    expect(result).toMatchObject({
      kind: "needs_login",
      signinId: "bsn_1",
      recheckAt: NOW + SIGNIN_RECHECK_MS,
    });
    expect(lost).toEqual(["bsn_1"]);
    expect(notified).toEqual(["bsn_1"]);
  });

  test("a sign-in that already needs a sign-in waits without starting a browser", async () => {
    const { step, request, runner, lost } = setup({ signin: signin({ status: "needs_login" }) });

    expect((await step(request)).kind).toBe("needs_login");
    expect(runner.runs).toHaveLength(0);
    expect(lost).toHaveLength(0);
  });

  test("a changed page, a removed or paused sign-in and a page off its site fail", async () => {
    expect(
      (
        await setup({
          outcomes: [{ ok: false, failure: "recipe_stale", message: "Never showed Users." }],
        }).step(setup({}).request)
      ).kind,
    ).toBe("failed");

    const removed = setup({ signin: null });
    expect(await removed.step(removed.request)).toMatchObject({ kind: "failed" });

    const paused = setup({ signin: signin({ status: "paused" }) });
    expect(await paused.step(paused.request)).toMatchObject({ kind: "failed" });

    const offSite = setup({ signin: signin({ sites: ["okta.com"] }) });
    const result = await offSite.step(offSite.request);
    expect(result).toMatchObject({ kind: "failed" });
    expect(offSite.runner.runs).toHaveLength(0);
  });

  test("a refused proof keeps the capture and says why", async () => {
    const { step, request } = setup({ outcomes: [captured], proofError: "Not applicable." });

    const result = await step(request);

    expect(result.kind).toBe("failed");

    if (result.kind === "failed") expect(result.error).toContain("cap_1");
  });
});

describe("browser capture step on the desktop (ADR 0058)", () => {
  test("a desktop sign-in gets one job and waits for the owner's app, not the runner", async () => {
    const env = setup({ signin: signin({ runner: "desktop" }) });

    const first = await env.step(env.request);
    const second = await env.step(env.request);

    expect(first).toMatchObject({ kind: "needs_login", reason: "desktop", signinId: "bsn_1" });
    expect(second.kind).toBe("needs_login");
    expect(env.jobs.size).toBe(1);
    expect(env.jobs.get("wfr_1/capture")).toMatchObject({
      ownerUserId: "user_1",
      expectText: "Users",
    });
    expect(env.runner.runs).toHaveLength(0);
  });

  test("a finished job's capture becomes the proof", async () => {
    const env = setup({
      signin: signin({ runner: "desktop" }),
      job: { status: "done", captureId: "cap_desktop" },
    });

    expect(await env.step(env.request)).toMatchObject({
      kind: "captured",
      output: { capture_id: "cap_desktop", proof_id: "prf_1" },
    });
    expect(env.proofs[0]).toMatchObject({ captureId: "cap_desktop", evidenceId: "evd_1" });
  });

  test("a job that failed on a lost sign-in runs again once the sign-in works", async () => {
    const env = setup({
      signin: signin({ runner: "desktop" }),
      job: { status: "failed", failure: "signin_lost", error: "Asked to sign in." },
    });

    expect((await env.step(env.request)).kind).toBe("needs_login");
    expect(env.retried).toEqual(["dcj_1"]);
  });

  test("a job that found a changed page fails the step with the reason", async () => {
    const env = setup({
      signin: signin({ runner: "desktop" }),
      job: { status: "failed", failure: "recipe_stale", error: 'Never showed "Users".' },
    });

    const result = await env.step(env.request);

    expect(result.kind).toBe("failed");

    if (result.kind === "failed") expect(result.error).toContain("expected text");
  });

  test("a fresh sign-in the runner finds lost moves to the desktop instead of asking again", async () => {
    const env = setup({
      signin: signin({ fresh: true }),
      outcomes: [{ ok: false, failure: "signin_lost", message: "The page asked to sign in." }],
    });

    expect(await env.step(env.request)).toMatchObject({ kind: "needs_login", reason: "desktop" });
    expect(env.moved).toEqual(["bsn_1"]);
    expect(env.lost).toEqual([]);
    expect(env.notified).toEqual([]);
    expect(env.jobs.size).toBe(1);
  });

  test("a used sign-in that is lost asks for a sign-in, and a server without jobs never moves it", async () => {
    const used = setup({
      outcomes: [{ ok: false, failure: "signin_lost", message: "The page asked to sign in." }],
    });

    await used.step(used.request);

    expect(used.moved).toEqual([]);
    expect(used.lost).toEqual(["bsn_1"]);

    const noJobs = setup({
      signin: signin({ fresh: true }),
      noDesktop: true,
      outcomes: [{ ok: false, failure: "signin_lost", message: "The page asked to sign in." }],
    });

    await noJobs.step(noJobs.request);

    expect(noJobs.moved).toEqual([]);
    expect(noJobs.lost).toEqual(["bsn_1"]);
  });
});

describe("browser capture step and the agent's judge (ADR 0061)", () => {
  test("the runner gets the step's proof summary, so the agent knows what the page is for", async () => {
    const env = setup({ outcomes: [captured] });

    await env.step(env.request);

    expect(env.runner.runs[0]).toMatchObject({
      purpose: "Google Workspace user list",
      account: "admin@acme.com",
    });
  });

  test("a page the agent could not judge waits a short while and loses no sign-in", async () => {
    const env = setup({
      outcomes: [{ ok: false, failure: "judge_unavailable", message: "The agent did not answer." }],
    });

    const result = await env.step(env.request);

    expect(result).toMatchObject({
      kind: "needs_login",
      reason: "judge",
      recheckAt: NOW + JUDGE_RECHECK_MS,
    });
    expect(env.lost).toEqual([]);
    expect(env.notified).toEqual([]);
  });

  test("a fresh sign-in that asks 'verify it's you' asks for a sign-in, not the desktop", async () => {
    const env = setup({
      signin: signin({ fresh: true }),
      outcomes: [
        {
          ok: false,
          failure: "signin_lost",
          message: "google.com asked the signed-in person to confirm who they are again.",
          verdict: "verify_identity",
        },
      ],
    });

    expect(await env.step(env.request)).toMatchObject({
      kind: "needs_login",
      reason: "needs_login",
    });
    expect(env.moved).toEqual([]);
    expect(env.lost).toEqual(["bsn_1"]);
  });

  test("a step that looks again while its sign-in is still lost reminds the owner", async () => {
    const env = setup({ signin: signin({ status: "needs_login" }) });

    await env.step(env.request);

    expect(env.reminded).toEqual(["bsn_1"]);
    expect(env.runner.runs).toHaveLength(0);
  });

  test("a desktop sign-in that is lost waits for a sign-in, not the app, and reminds the owner", async () => {
    const env = setup({ signin: signin({ runner: "desktop", status: "needs_login" }) });

    const result = await env.step(env.request);

    expect(result).toMatchObject({ kind: "needs_login", reason: "needs_login" });
    expect(env.reminded).toEqual(["bsn_1"]);
    // The job is still queued, so the app captures the page right after the sign-in.
    expect(env.jobs.get("wfr_1/capture")?.status).toBe("pending");
  });
});

describe("a run that waits too long for a sign-in (ADR 0061)", () => {
  test("gives up after a week with one last message, and the desktop app stops trying", async () => {
    const env = setup({ signin: signin({ runner: "desktop", status: "needs_login" }) });

    // Day 1: the step waits and reminds.
    expect((await env.step(env.request)).kind).toBe("needs_login");

    const result = await env.step({ ...env.request, runStartedAt: NOW - SIGNIN_WAIT_MAX_MS });

    expect(result).toMatchObject({ kind: "failed" });
    expect(result.kind === "failed" ? result.error : "").toContain("Run now");
    expect(env.gaveUp).toEqual(["bsn_1/wfr_1"]);
    expect(env.jobs.get("wfr_1/capture")).toMatchObject({
      status: "failed",
      failure: "signin_lost",
    });
  });

  test("a sandbox sign-in gives up the same way, without a job", async () => {
    const env = setup({ signin: signin({ status: "needs_login" }) });

    const result = await env.step({ ...env.request, runStartedAt: NOW - SIGNIN_WAIT_MAX_MS - 1 });

    expect(result.kind).toBe("failed");
    expect(env.reminded).toEqual([]);
    expect(env.gaveUp).toEqual(["bsn_1/wfr_1"]);
  });
});
