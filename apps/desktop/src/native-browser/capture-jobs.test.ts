import { describe, expect, test } from "bun:test";
import type { DesktopCaptureAnswer, DesktopCaptureJob, DesktopCaptureResult } from "@comp/core/api";
import { browserPartition } from "@comp/core/desktop";
import {
  backoffMs,
  createCaptureJobRunner,
  type PageCapture,
  postCaptureResult,
  QUIET_AFTER_RUN_MS,
  resultOf,
  SIGNIN_SETTLE_MS,
} from "./capture-jobs.ts";

const job: DesktopCaptureJob = {
  id: "dcj_1",
  url: "https://admin.google.com/ac/users",
  sites: ["google.com"],
  expect_text: "Users",
  account: "admin@acme.example",
  full_page: true,
};

const page: PageCapture = {
  url: "https://admin.google.com/ac/users",
  title: "Users",
  capturedAt: "2026-12-04T09:00:00.000Z",
  viewport: { width: 1440, height: 900, deviceScale: 2 },
  userAgent: "Chrome",
  text: "USERS\nSigned in as Admin@Acme.example",
  reading: { text: "USERS", labels: "Google Account: Admin (admin@acme.example)" },
  png: Uint8Array.from([1, 2, 3]),
};

const account = { userId: "usr_pat", workspaceId: "ws_acme" };

describe("scheduled captures in the desktop app (ADR 0058)", () => {
  test("the result carries the reading for the agent's judge, and the whole text's hash", () => {
    const result = resultOf(job, page);

    expect(result).toMatchObject({
      ok: true,
      png: "AQID",
      shows_expected: true,
      shows_account: true,
      viewport: { width: 1440, height: 900, device_scale: 2 },
      reading: { text: "USERS", labels: "Google Account: Admin (admin@acme.example)" },
    });

    if (result.ok) expect(result.text_sha256).toMatch(/^[0-9a-f]{64}$/);

    // The account in a label counts for the hint an older API reads.
    expect(resultOf(job, { ...page, text: "Users" })).toMatchObject({ shows_account: true });
    expect(
      resultOf(job, { ...page, text: "Sign in", reading: { text: "Sign in", labels: "" } }),
    ).toMatchObject({ shows_expected: false, shows_account: false });
  });

  test("each job runs once in the member's partition and posts its result", async () => {
    const opened: { partition: string; url: string }[] = [];
    const posted: { token: string; jobId: string; result: DesktopCaptureResult }[] = [];

    const run = createCaptureJobRunner({
      capture: async (input) => {
        opened.push({ partition: input.partition, url: input.url });

        if (input.url.includes("broken")) throw new Error("net::ERR_NAME_NOT_RESOLVED");

        return page;
      },
      post: async (token, jobId, result) => {
        posted.push({ token, jobId, result });

        return { status: "done" as const };
      },
      log: () => undefined,
    });

    const broken = { ...job, id: "dcj_2", url: "https://broken.google.com/" };

    // The same job twice in a row starts once.
    void run({ token: "da1_x", account, jobs: [job] });
    await run({ token: "da1_x", account, jobs: [job, broken] });

    expect(opened.map((entry) => entry.partition)).toEqual([
      browserPartition("usr_pat", "ws_acme"),
      browserPartition("usr_pat", "ws_acme"),
    ]);
    expect(posted.map((entry) => entry.jobId)).toEqual(["dcj_1", "dcj_2"]);
    expect(posted[1]?.result).toEqual({
      ok: false,
      stage: "open",
      error: "net::ERR_NAME_NOT_RESOLVED",
    });
  });

  test("a failed post is logged and the next job still runs", async () => {
    const logs: string[] = [];
    let posts = 0;

    const run = createCaptureJobRunner({
      capture: async () => page,
      post: async () => {
        posts += 1;

        if (posts === 1) throw new Error("offline");

        return { status: "done" as const };
      },
      log: (message) => logs.push(message),
    });

    await run({ token: "da1_x", account, jobs: [job, { ...job, id: "dcj_2" }] });

    expect(posts).toBe(2);
    expect(logs).toHaveLength(1);
  });

  test("the result goes to the job's own route with the device token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];

    const post = postCaptureResult({
      fetch: async (url, init) => {
        calls.push({ url, init });

        return Response.json({ status: "retry" });
      },
      apiUrl: "https://api.example",
      path: "/api/device-agent/capture-jobs",
    });

    expect(await post("da1_x", "dcj_1", { ok: false, stage: "open", error: "x" })).toEqual({
      status: "retry",
    });

    expect(calls[0]?.url).toBe("https://api.example/api/device-agent/capture-jobs/dcj_1");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer da1_x");

    const refusing = postCaptureResult({
      fetch: async () => new Response("{}", { status: 404 }),
      apiUrl: "https://api.example",
      path: "/api/device-agent/capture-jobs",
    });

    await expect(
      refusing("da1_x", "dcj_1", { ok: false, stage: "open", error: "x" }),
    ).rejects.toThrow("404");
  });
});

/** A runner with a hand-driven clock, timers and cookie watch. */
function waitingRig(answers: DesktopCaptureAnswer[]) {
  let clock = 1_000_000;
  const timers: { at: number; run: () => void }[] = [];
  const listeners = new Map<string, (domain: string) => void>();
  const opened: string[] = [];
  const stopped: string[] = [];
  const asked: string[] = [];

  const run = createCaptureJobRunner({
    capture: async (input) => {
      opened.push(input.url);

      return page;
    },
    post: async () => answers.shift() ?? { status: "done" },
    onSigninNeeded: (needed) => asked.push(needed.id),
    log: () => undefined,
    now: () => clock,
    later: (task, ms) => {
      timers.push({ at: clock + ms, run: task });
    },
    watchCookies: (partition, listener) => {
      listeners.set(partition, listener);

      return () => {
        listeners.delete(partition);
        stopped.push(partition);
      };
    },
  });

  return {
    run,
    opened,
    stopped,
    asked,
    listeners,
    partition: browserPartition("usr_pat", "ws_acme"),
    advance: (ms: number) => {
      clock += ms;

      for (const timer of timers.splice(0))
        if (timer.at <= clock) timer.run();
        else timers.push(timer);
    },
  };
}

describe("jobs that wait for a sign-in (ADR 0061)", () => {
  test("the wait doubles from 2 hours up to 8", () => {
    expect([1, 2, 3, 4].map((misses) => backoffMs(misses) / 3_600_000)).toEqual([2, 4, 8, 8]);
  });

  test("a job sent back to wait sits out check-ins until its wait ends", async () => {
    const rig = waitingRig([
      { status: "retry", reason: "signin" },
      { status: "retry", reason: "judge" },
    ]);

    await rig.run({ token: "da1_x", account, jobs: [job] });
    // The next hourly check-in brings it again: it waits.
    rig.advance(3_600_000);
    await rig.run({ token: "da1_x", account, jobs: [job] });

    expect(rig.opened).toHaveLength(1);

    rig.advance(3_600_000);
    await rig.run({ token: "da1_x", account, jobs: [job] });

    expect(rig.opened).toHaveLength(2);
    // Only the try that needed a sign-in asks the person.
    expect(rig.asked).toEqual(["dcj_1"]);
  });

  test("a sign-in to the job's site runs it at once, after the cookies settle", async () => {
    const rig = waitingRig([{ status: "retry", reason: "signin" }, { status: "done" }]);

    await rig.run({ token: "da1_x", account, jobs: [job] });

    const listener = rig.listeners.get(rig.partition);

    expect(listener).toBeDefined();

    // The capture window's own cookies, right after its run, are not a sign-in.
    listener?.(".google.com");
    rig.advance(SIGNIN_SETTLE_MS);
    expect(rig.opened).toHaveLength(1);

    rig.advance(QUIET_AFTER_RUN_MS);
    // Another site's cookie is not this job's sign-in.
    listener?.(".example.org");
    rig.advance(SIGNIN_SETTLE_MS);
    expect(rig.opened).toHaveLength(1);

    listener?.("accounts.google.com");
    listener?.(".google.com");
    rig.advance(SIGNIN_SETTLE_MS);
    await Promise.resolve();
    await rig.run({ token: "da1_x", account, jobs: [] });

    expect(rig.opened).toHaveLength(2);
    // Done: nothing waits in the partition, so it is no longer watched.
    expect(rig.stopped).toEqual([rig.partition]);
  });
});
