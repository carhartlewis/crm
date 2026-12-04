import { describe, expect, test } from "bun:test";
import type { BrowserCookie } from "@comp/core/evidence-capture";
import {
  BASE_HOSTS,
  captureNetwork,
  cookiesAfter,
  createSandboxCaptureRunner,
  outcomeOf,
  RUNNER_PATHS,
  type RunnerNetwork,
  type RunnerSandbox,
  type ScriptResult,
} from "./browser-runner.ts";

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
    showsExpected: true,
    showsAccount: true,
    ...patch,
  });

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const input = { sites, fullPage: true, expectText: "Users", account: "admin@acme.com" };

describe("outcomeOf", () => {
  test("a page on the site with the text and the account is a capture", () => {
    const outcome = outcomeOf(
      input,
      seen(),
      png,
      JSON.stringify({ cookies: [cookie(".google.com"), cookie("evil.test")] }),
    );

    expect(outcome.ok).toBe(true);

    if (!outcome.ok) return;

    expect(outcome.facts.url).toBe("https://admin.google.com/ac/users");
    expect(outcome.facts.fullPage).toBe(true);
    expect(outcome.facts.viewport.deviceScale).toBe(2);
    // Only the sign-in's own cookies go back into the vault.
    expect(outcome.cookies.map((entry) => entry.domain)).toEqual([".google.com"]);
  });

  test("an identity provider's page means the sign-in is lost", () => {
    const outcome = outcomeOf(
      input,
      seen({ url: "https://accounts.google.com/v3/signin/identifier" }),
      png,
      null,
    );

    expect(outcome).toMatchObject({ ok: false, failure: "signin_lost" });
  });

  test("a page off the sign-in's sites means the sign-in is lost", () => {
    expect(outcomeOf(input, seen({ url: "https://example.com/" }), png, null)).toMatchObject({
      ok: false,
      failure: "signin_lost",
    });
  });

  test("another account means the sign-in is lost", () => {
    expect(outcomeOf(input, seen({ showsAccount: false }), png, null)).toMatchObject({
      ok: false,
      failure: "signin_lost",
    });
  });

  test("the right page without the expected text has changed", () => {
    expect(outcomeOf(input, seen({ showsExpected: false }), png, null)).toMatchObject({
      ok: false,
      failure: "recipe_stale",
    });
  });

  test("a page that did not open, or no result, failed", () => {
    expect(
      outcomeOf(input, JSON.stringify({ ok: false, stage: "open", error: "timeout" }), null, null),
    ).toMatchObject({ ok: false, failure: "page_failed" });
    expect(outcomeOf(input, null, null, null)).toMatchObject({ ok: false, failure: "page_failed" });
    expect(outcomeOf(input, "not json", png, null)).toMatchObject({
      ok: false,
      failure: "page_failed",
    });
  });

  test("an empty image failed", () => {
    expect(outcomeOf(input, seen(), new Uint8Array(), null)).toMatchObject({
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
      writeFiles: async (entries) => {
        for (const entry of entries)
          written.set(entry.path, new TextDecoder().decode(entry.content));
      },
      runCommand: async (command) => {
        log.push(`${command.cmd} ${command.args.join(" ")}`);

        return { exitCode: 0 };
      },
      readFile: async (path) => files[path] ?? null,
      updateNetworkPolicy: async (policy) => {
        networks.push(policy);
      },
      snapshot: async () => {
        snapshots += 1;

        return "snap_1";
      },
      stop: async () => {
        log.push("stop");
      },
    };
  };

  return {
    log,
    written,
    networks,
    snapshots: () => snapshots,
    sdk: { create: async (params: { readonly network: RunnerNetwork }) => sandbox(params.network) },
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

    const runner = createSandboxCaptureRunner({
      sdk: fake.sdk,
      snapshots: {
        get: async (name) => stored.get(name) ?? null,
        set: async (name, id) => {
          stored.set(name, id);
        },
      },
      region: "iad1",
    });

    const outcome = await runner.run({
      url: "https://admin.google.com/ac/users",
      sites,
      cookies: [cookie(".google.com")],
      expectText: "Users",
      account: "admin@acme.com",
      fullPage: true,
    });

    expect(outcome.ok).toBe(true);
    expect(fake.snapshots()).toBe(1);
    // The base reaches only its setup hosts; the capture only the site's.
    expect(fake.networks[0]).toEqual({ allow: BASE_HOSTS });
    expect(fake.networks).toContainEqual(captureNetwork(sites));
    expect(fake.networks.at(-1)).toBe("deny-all");
    // The cookies go in a file, never on a command line.
    expect(fake.written.get(RUNNER_PATHS.state)).toContain("secret");
    expect(fake.log.join("\n")).not.toContain("secret");

    await runner.run({ url: "https://admin.google.com/", sites, cookies: [], fullPage: false });

    expect(fake.snapshots()).toBe(1);
  });
});
