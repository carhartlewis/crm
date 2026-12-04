import { describe, expect, test } from "bun:test";
import type { DesktopCaptureResult } from "@comp/core/api";
import type { CaptureInput } from "./contracts.ts";
import {
  type DesktopJob,
  DesktopJobNotFound,
  type DesktopJobStore,
  makeDesktopCaptures,
} from "./desktop-jobs.ts";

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
    ...patch,
  }) satisfies DesktopCaptureResult;

function setup(job: DesktopJob = pending, member: string | null = "user_1") {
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
        entry.status === "pending" ? [Object.assign({ sites: ["google.com"] }, entry)] : [],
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
  };

  const desktop = makeDesktopCaptures({
    jobs: store,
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

  return { desktop, jobs, captures, lost, working, resumed };
}

describe("desktop capture jobs (ADR 0058)", () => {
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
      },
    ]);

    expect(await setup(pending, null).desktop.jobsFor(device)).toEqual([]);
  });

  test("a good page is stored as the step's capture, and the step wakes", async () => {
    const env = setup();

    expect(await env.desktop.complete(device, "dcj_1", seen())).toBe("done");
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
    expect(await env.desktop.complete(device, "dcj_1", seen())).toBe("done");
    expect(env.captures).toHaveLength(1);
  });

  test("the API judges the page: a sign-in page loses the sign-in and keeps the job queued", async () => {
    const lostEnv = setup();

    expect(
      await lostEnv.desktop.complete(
        device,
        "dcj_1",
        seen({ url: "https://accounts.google.com/v3/signin/identifier" }),
      ),
    ).toBe("failed");
    // The job stays queued: the check-in after the person signs in again captures it.
    expect(lostEnv.jobs.get("dcj_1")).toMatchObject({ status: "pending", failure: null });
    expect(lostEnv.lost).toEqual(["bsn_1"]);
    expect(lostEnv.resumed).toEqual([]);

    const stale = setup();

    await stale.desktop.complete(device, "dcj_1", seen({ shows_expected: false }));

    expect(stale.jobs.get("dcj_1")).toMatchObject({ status: "failed", failure: "recipe_stale" });
    expect(stale.lost).toEqual([]);

    const broken = setup();

    await broken.desktop.complete(device, "dcj_1", { ok: false, stage: "open", error: "timeout" });

    expect(broken.jobs.get("dcj_1")).toMatchObject({ status: "failed", failure: "page_failed" });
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
