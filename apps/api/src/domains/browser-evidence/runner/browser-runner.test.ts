import { describe, expect, test } from "bun:test";
import type { BrowserCookie } from "@comp/core/evidence-capture";
import { Effect } from "effect";
import {
  createSandboxCaptureRunner,
  type RunnerNetwork,
  type RunnerSandbox,
} from "./browser-runner.ts";
import type { PageJudgement } from "../contracts.ts";
import { createFixturePageJudge, judged } from "../judge/page-judge-memory.ts";
import { captureNetwork, cookiesAfter, observedOf, type ScriptResult } from "./capture-outcome.ts";
import { BASE_HOSTS, RUNNER_PATHS } from "./capture-script.ts";

const sites = ["google.com"];

const cookie = (domain: string): BrowserCookie => ({
  name: "SID",
  value: "secret",
  domain,
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
});

const seen = (patch: Partial<Extract<ScriptResult, { readonly ok: true }>> = {}) =>
  JSON.stringify({
    ok: true,
    url: "https://admin.google.com/ac/users",
    title: "Users - Admin Console",
    capturedAt: "2026-12-04T09:00:00.000Z",
    viewport: { width: 1440, height: 900, deviceScale: 2 },
    userAgent: "Chrome",
    textSha256: "a".repeat(64),
    reading: { text: "Users", labels: "Google Account: Admin (admin@acme.com)" },
    ...patch,
  });

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const input = { sites, fullPage: true, expectText: "Users", account: "admin@acme.com" };

describe("observedOf", () => {
  test("a finished page is observed for the judge, with the capture it would become", () => {
    const observed = observedOf(
      input,
      seen(),
      png,
      JSON.stringify({ cookies: [cookie(".google.com"), cookie("evil.test")] }),
    );

    expect(observed.ok).toBe(true);

    if (!observed.ok) return;

    // The judge reads the labels, where consoles name the signed-in account.
    expect(observed.page.reading.labels).toContain("admin@acme.com");
    expect(observed.ready.facts.url).toBe("https://admin.google.com/ac/users");
    expect(observed.ready.facts.fullPage).toBe(true);
    expect(observed.ready.facts.viewport.deviceScale).toBe(2);
    // Only the sign-in's own cookies go back into the vault.
    expect(observed.ready.cookies.map((entry) => entry.domain)).toEqual([".google.com"]);
  });

  test("a sign-in page is observed too: the agent, not a rule here, decides what it is", () => {
    const observed = observedOf(
      input,
      seen({ url: "https://accounts.google.com/v3/signin/identifier" }),
      png,
      null,
    );

    expect(observed.ok).toBe(true);
  });

  test("a page that did not open, or no result, failed", () => {
    expect(
      observedOf(input, JSON.stringify({ ok: false, stage: "open", error: "timeout" }), png, null),
    ).toMatchObject({ ok: false, failure: "page_failed" });
    expect(observedOf(input, null, png, null)).toMatchObject({
      ok: false,
      failure: "page_failed",
    });
    expect(observedOf(input, null, null, null)).toMatchObject({
      ok: false,
      failure: "page_failed",
    });
    expect(observedOf(input, "not json", png, null)).toMatchObject({
      ok: false,
      failure: "page_failed",
    });
  });

  test("an empty image failed", () => {
    expect(observedOf(input, seen(), new Uint8Array(), null)).toMatchObject({
      ok: false,
      failure: "page_failed",
    });
  });
});

describe("cookiesAfter", () => {
  test("keeps only cookies of the sites, and reads nothing from bad files", () => {
    expect(
      cookiesAfter(
        JSON.stringify({ cookies: [cookie("admin.google.com"), cookie("tracker.test")] }),
        sites,
      )?.map((entry) => entry.domain),
    ).toEqual(["admin.google.com"]);
    expect(cookiesAfter(null, sites)).toBeNull();
    expect(cookiesAfter("{", sites)).toBeNull();
  });
});

describe("captureNetwork", () => {
  test("reaches the site, the sites its pages need, and their subdomains", () => {
    const allow = captureNetwork(sites).allow;

    expect(allow).toContain("google.com");
    expect(allow).toContain("*.google.com");
    expect(allow).toContain("*.gstatic.com");
    expect(allow).not.toContain("*.amazonaws.com");
  });
});

/** A fake sandbox: records what the runner does and answers from `files`. */
function fakeSdk(files: Record<string, Uint8Array | null>) {
  const log: string[] = [];
  const written = new Map<string, string>();
  const networks: RunnerNetwork[] = [];
  let snapshots = 0;

  const sandbox = (network: RunnerNetwork): RunnerSandbox => {
    networks.push(network);

    return {
      writeFiles: (entries) =>
        Effect.sync(() => {
          for (const entry of entries)
            written.set(entry.path, new TextDecoder().decode(entry.content));
        }),
      runCommand: (command) =>
        Effect.sync(() => {
          log.push(`${command.cmd} ${command.args.join(" ")}`);

          return { exitCode: 0 };
        }),
      readFile: (path) => Effect.succeed(files[path] ?? null),
      updateNetworkPolicy: (policy) =>
        Effect.sync(() => {
          networks.push(policy);
        }),
      snapshot: () =>
        Effect.sync(() => {
          snapshots += 1;

          return "snap_1";
        }),
      stop: () =>
        Effect.sync(() => {
          log.push("stop");
        }),
    };
  };

  return {
    log,
    written,
    networks,
    snapshots: () => snapshots,
    sdk: {
      create: (params: { readonly network: RunnerNetwork }) =>
        Effect.sync(() => sandbox(params.network)),
    },
  };
}

describe("createSandboxCaptureRunner", () => {
  test("builds the base once, captures behind the site's network, then cuts the network", async () => {
    const fake = fakeSdk({
      [RUNNER_PATHS.result]: new TextEncoder().encode(seen()),
      [RUNNER_PATHS.png]: png,
      [RUNNER_PATHS.stateOut]: new TextEncoder().encode(
        JSON.stringify({ cookies: [cookie(".google.com")] }),
      ),
    });

    const stored = new Map<string, string>();
    const judge = createFixturePageJudge();

    const runner = createSandboxCaptureRunner({
      judge,
      sdk: fake.sdk,
      snapshots: {
        get: (name) => Effect.sync(() => stored.get(name) ?? null),
        set: (name, id) =>
          Effect.sync(() => {
            stored.set(name, id);
          }),
      },
      region: "iad1",
    });

    const outcome = await Effect.runPromise(
      runner.run({
        url: "https://admin.google.com/ac/users",
        sites,
        cookies: [cookie(".google.com")],
        expectText: "Users",
        account: "admin@acme.com",
        fullPage: true,
      }),
    );

    expect(outcome.ok).toBe(true);
    // The agent judged the page after the sandbox stopped, with the step's account.
    expect(judge.requests[0]).toMatchObject({
      url: "https://admin.google.com/ac/users",
      account: "admin@acme.com",
      expect_text: "Users",
    });
    expect(fake.log.at(-1)).toBe("stop");
    expect(fake.snapshots()).toBe(1);
    // The base reaches only its setup hosts; the capture only the site's.
    expect(fake.networks[0]).toEqual({ allow: BASE_HOSTS });
    expect(fake.networks).toContainEqual(captureNetwork(sites));
    expect(fake.networks.at(-1)).toBe("deny-all");
    // The cookies go in a file, never on a command line.
    expect(fake.written.get(RUNNER_PATHS.state)).toContain("secret");
    expect(fake.log.join("\n")).not.toContain("secret");

    await Effect.runPromise(
      runner.run({ url: "https://admin.google.com/", sites, cookies: [], fullPage: false }),
    );

    expect(fake.snapshots()).toBe(1);
  });
});

/** What a finished sandbox run leaves behind. */
const finishedRun = () => ({
  [RUNNER_PATHS.result]: new TextEncoder().encode(seen()),
  [RUNNER_PATHS.png]: png,
});

/** One sandbox run whose page the agent judges as given. */
const judgedRun = (judgements: readonly PageJudgement[]) => {
  const runner = createSandboxCaptureRunner({
    judge: createFixturePageJudge(judgements),
    sdk: fakeSdk(finishedRun()).sdk,
    snapshots: { get: () => Effect.succeed("snap_1"), set: () => Effect.void },
    region: "iad1",
  });

  return Effect.runPromise(
    runner.run({
      url: "https://admin.google.com/ac/users",
      sites,
      cookies: [],
      fullPage: true,
    }),
  );
};

describe("the agent's verdict on a run", () => {
  test("each verdict becomes the run's outcome", async () => {
    expect(await judgedRun([judged("signed_out")])).toMatchObject({
      ok: false,
      failure: "signin_lost",
    });
    expect(await judgedRun([judged("verify_identity")])).toMatchObject({ failure: "signin_lost" });
    expect(await judgedRun([judged("wrong_account")])).toMatchObject({ failure: "signin_lost" });
    expect(await judgedRun([judged("changed")])).toMatchObject({ failure: "recipe_stale" });
    expect(await judgedRun([judged("error")])).toMatchObject({ failure: "page_failed" });
    expect(await judgedRun([judged("ready")])).toMatchObject({ ok: true });
  });

  test("an agent that does not answer leaves the run unjudged, not failed", async () => {
    expect(
      await judgedRun([{ kind: "unavailable", message: "The agent did not answer." }]),
    ).toEqual({
      ok: false,
      failure: "judge_unavailable",
      message: "The agent did not answer.",
    });
  });
});
