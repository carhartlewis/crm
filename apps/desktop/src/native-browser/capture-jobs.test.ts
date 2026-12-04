import { describe, expect, test } from "bun:test";
import type { DesktopCaptureJob, DesktopCaptureResult } from "@comp/core/api";
import { browserPartition } from "@comp/core/desktop";
import {
  createCaptureJobRunner,
  type PageCapture,
  postCaptureResult,
  resultOf,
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
  png: Uint8Array.from([1, 2, 3]),
};

const account = { userId: "usr_pat", workspaceId: "ws_acme" };

describe("scheduled captures in the desktop app (ADR 0058)", () => {
  test("the result says what the page showed, never its text", () => {
    const result = resultOf(job, page);

    expect(result).toMatchObject({
      ok: true,
      png: "AQID",
      shows_expected: true,
      shows_account: true,
      viewport: { width: 1440, height: 900, device_scale: 2 },
    });
    expect(JSON.stringify(result)).not.toContain("Signed in as");

    if (result.ok) expect(result.text_sha256).toMatch(/^[0-9a-f]{64}$/);

    expect(resultOf(job, { ...page, text: "Sign in" })).toMatchObject({
      shows_expected: false,
      shows_account: false,
    });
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

        return new Response("{}", { status: 200 });
      },
      apiUrl: "https://api.example",
      path: "/api/device-agent/capture-jobs",
    });

    await post("da1_x", "dcj_1", { ok: false, stage: "open", error: "x" });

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
