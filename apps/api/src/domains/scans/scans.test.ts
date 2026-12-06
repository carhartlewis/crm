import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { awsScanNetwork } from "./aws-network.ts";
import { ScanOutputInvalid, ScanRunnerError, ScansPaused } from "./errors.ts";
import { findingFingerprint, parseFindingLine, parseScanOutput, passKey } from "./findings.ts";
import { FIXTURE_ACCOUNT, fixtureOutput } from "./fixture-runner.ts";
import { planImport, type KnownFinding } from "./import.ts";
import { EXCLUDED_CHECKS, PROWLER_VERSION, scanCommand } from "./prowler.ts";
import { SCAN_SETUP, scanBaseName } from "./prowler-setup.ts";
import { unavailableRunner } from "./runner.ts";
import type { SandboxCreate, SandboxHandle } from "./sandbox-adapter.ts";
import { scanEnvironment, targetArgs } from "./scan-targets.ts";
import type { ScanSession } from "./sessions.ts";
import { scansHarness } from "./testing.ts";
import { createVercelRunner } from "./vercel-runner-adapter.ts";

/** Runs a runner's effect on a test clock at 0. */
const atZero = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())));

const HOUR_MS = 3_600_000;

const credentials = {
  provider: "aws" as const,
  accessKeyId: "ASIAEXAMPLEEXAMPLE12",
  secretAccessKey: "secret-access-key-that-must-not-leak",
  sessionToken: "session-token-that-must-not-leak",
};

/** One converter line of an IAM check, with a resource uid and name. */
const line = (uid: string, name: string) =>
  JSON.stringify({
    check_id: "iam_root_mfa_enabled",
    service: "iam",
    severity: "critical",
    title: "Root has MFA",
    status_detail: "",
    description: "",
    risk: "",
    remediation: "",
    references: [],
    account_id: "123456789012",
    region: "us-east-1",
    resource_uid: uid,
    resource_name: name,
    resource_type: "",
  });

describe("findings (9.1.6)", () => {
  test("the fingerprint is sha256 of provider, account, region or global, check and resource", () => {
    const base = {
      provider: "aws",
      accountId: "123456789012",
      checkId: "s3_bucket_public_access_block",
      resourceId: "arn:aws:s3:::invoices",
    };

    const global = findingFingerprint({ ...base, region: "" });

    expect(global).toBe(
      new Bun.CryptoHasher("sha256")
        .update("aws|123456789012|global|s3_bucket_public_access_block|arn:aws:s3:::invoices")
        .digest("hex"),
    );
    expect(findingFingerprint({ ...base, region: "global" })).toBe(global);
    expect(findingFingerprint({ ...base, region: "eu-west-1" })).not.toBe(global);
  });

  test("the resource id falls back to the uid, then the name, then check:account:region", () => {
    expect(parseFindingLine(line("arn:aws:iam::123456789012:root", "root"))?.resourceId).toBe(
      "arn:aws:iam::123456789012:root",
    );
    expect(parseFindingLine(line("", "root"))?.resourceId).toBe("root");
    expect(parseFindingLine(line("", ""))?.resourceId).toBe(
      "iam_root_mfa_enabled:123456789012:us-east-1",
    );
  });

  test("a line with an unknown field or a bad check id is dropped", () => {
    const good = JSON.parse(
      fixtureOutput({ findings: [{ checkId: "ec2_x", resourceUid: "i-1" }] }).findings,
    );

    expect(parseFindingLine(JSON.stringify(good))).not.toBeNull();
    expect(parseFindingLine(JSON.stringify({ ...good, secret: "x" }))).toBeNull();
    expect(parseFindingLine(JSON.stringify({ ...good, check_id: "Bad Check" }))).toBeNull();
    expect(parseFindingLine("not json")).toBeNull();
  });

  test("informational severities import as info", () => {
    const output = fixtureOutput({
      findings: [{ checkId: "ec2_x", resourceUid: "i-1", severity: "informational" }],
    });

    expect(parseScanOutput(output).findings[0]?.severity).toBe("info");
  });

  test("only a complete, clean, uncut scan is full", () => {
    expect(parseScanOutput(fixtureOutput({ full: true })).coverage).toBe("full");
    expect(parseScanOutput(fixtureOutput({ full: false })).coverage).toBe("partial");
    expect(parseScanOutput(fixtureOutput({ full: true, exitCode: 3 })).coverage).toBe("partial");

    const cut = {
      ...fixtureOutput({}),
      summary: JSON.stringify({
        failed: 20_001,
        passed: 0,
        truncated: true,
        passesTruncated: false,
        readable: true,
      }),
    };

    expect(parseScanOutput(cut).coverage).toBe("partial");
    expect(() => parseScanOutput({ ...fixtureOutput({}), summary: "" })).toThrow(ScanOutputInvalid);
  });
});

describe("the scan sandbox (9.1.5)", () => {
  const target = { provider: "aws" as const, accountId: FIXTURE_ACCOUNT, regions: ["eu-west-1"] };

  test("the network policy lists only the provider's exact hosts", () => {
    const { allow } = awsScanNetwork(FIXTURE_ACCOUNT, ["eu-west-1"]);

    expect(allow).toContain("ec2.eu-west-1.amazonaws.com");
    expect(allow).toContain("iam.amazonaws.com");
    expect(allow).toContain(`${FIXTURE_ACCOUNT}.s3-control.eu-west-1.amazonaws.com`);
    expect(allow).toContain("sts.us-east-1.amazonaws.com");
    expect(allow).not.toContain("ec2.us-west-1.amazonaws.com");

    for (const host of allow) {
      expect(host).not.toContain("*");
      expect(host).toMatch(/\.amazonaws\.com$/);
    }

    expect(allow).not.toContain("pypi.org");
    expect(() => awsScanNetwork("not-an-account", ["eu-west-1"])).toThrow();
    expect(() => awsScanNetwork(FIXTURE_ACCOUNT, ["eu-west-1; curl evil"])).toThrow();
  });

  test("the command pins Prowler, leaves out the secret checks and holds no credential", () => {
    const { args } = scanCommand(target);
    const script = args.join(" ");

    for (const check of EXCLUDED_CHECKS.aws) expect(script).toContain(check);

    expect(script).not.toContain(credentials.secretAccessKey);
    expect(script).toContain("-f eu-west-1");
    expect(JSON.stringify(SCAN_SETUP.python)).toContain(`prowler==${PROWLER_VERSION}`);
    expect(scanEnvironment(target, credentials)).toEqual({
      AWS_ACCESS_KEY_ID: credentials.accessKeyId,
      AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
      AWS_SESSION_TOKEN: credentials.sessionToken,
      AWS_DEFAULT_REGION: "eu-west-1",
    });
    expect(() => targetArgs({ ...target, regions: [] })).toThrow();
  });

  test("the base name changes with the region and a rebuild label", () => {
    const base = scanBaseName({ sandboxRegion: "iad1" });

    expect(base).toMatch(/^comp-scan-[0-9a-f]{20}$/);
    expect(scanBaseName({ sandboxRegion: "fra1" })).not.toBe(base);
    expect(scanBaseName({ sandboxRegion: "iad1", rebuild: "2" })).not.toBe(base);
  });

  test("the Vercel runner builds the base once, scans with the provider hosts, then denies all", async () => {
    const created: SandboxCreate[] = [];
    const policies: (object | string)[] = [];
    const commands: { env: Record<string, string> | null; args: string[] }[] = [];
    const store = new Map<string, string>();
    const output = fixtureOutput({ findings: [{ checkId: "ec2_x", resourceUid: "i-1" }] });

    const files = new Map([
      ["/tmp/scan/done", ""],
      ["/tmp/scan/exit", "0\n"],
      ["/tmp/scan/coverage-complete", "10\n"],
      ["/tmp/scan/findings.ndjson", output.findings],
      ["/tmp/scan/passes.ndjson", ""],
      ["/tmp/scan/summary.json", output.summary],
    ]);

    const handle: SandboxHandle = {
      runCommand: async (params) => {
        commands.push({ args: params.args, env: params.env ?? null });

        return { exitCode: 0 };
      },
      readFileToBuffer: async ({ path }) =>
        files.has(path) ? new TextEncoder().encode(files.get(path) ?? "") : null,
      updateNetworkPolicy: async (policy) => {
        policies.push(policy);

        return policy;
      },
      snapshot: async () => ({ snapshotId: "snap_1" }),
      stop: async () => ({ status: "stopped" }),
    };

    const runner = createVercelRunner({
      sdk: {
        create: async (params) => {
          created.push(params);

          return handle;
        },
      },
      snapshots: {
        get: async (name) => store.get(name) ?? null,
        set: async (name, id) => {
          store.set(name, id);
        },
      },
      region: "iad1",
    });

    const raw = await atZero(runner.run({ target, credentials, deadline: new Date(HOUR_MS) }));

    expect(parseScanOutput(raw).coverage).toBe("full");
    expect(created).toHaveLength(2);
    expect(created[0]?.networkPolicy).toEqual({ allow: ["pypi.org", "files.pythonhosted.org"] });
    expect(created[1]?.source).toEqual({ type: "snapshot", snapshotId: "snap_1" });
    expect(created[1]?.networkPolicy).toEqual(awsScanNetwork(FIXTURE_ACCOUNT, ["eu-west-1"]));
    expect(created[1]?.resources).toEqual({ vcpus: 2 });
    // The base build has no credential; only the scan command gets them.
    expect(commands.flatMap((command) => (command.env ? [command.env] : []))).toEqual([
      scanEnvironment(target, credentials),
    ]);
    expect(policies.at(-1)).toBe("deny-all");

    await atZero(runner.run({ target, credentials, deadline: new Date(HOUR_MS) }));

    expect(created).toHaveLength(3);
  });

  test("without sandbox credentials a scan fails with scanner_unavailable", async () => {
    const run = atZero(unavailableRunner.run({ target, credentials, deadline: new Date(HOUR_MS) }));

    await expect(run).rejects.toBeInstanceOf(ScanRunnerError);
    await expect(run).rejects.toMatchObject({ code: "scanner_unavailable" });
  });
});

describe("the import (9.1.6)", () => {
  const started = new Date("2026-12-03T10:00:00.000Z");
  const before = new Date("2026-12-02T10:00:00.000Z");

  const scan = (coverage: "full" | "partial") => ({
    id: "vsc_2",
    provider: "aws",
    accounts: [FIXTURE_ACCOUNT],
    regions: ["us-east-1"],
    startedAt: started,
    coverage,
  });

  const row = (overrides: Partial<KnownFinding>): KnownFinding => {
    const base = {
      id: "vfd_1",
      provider: "aws",
      accountKey: FIXTURE_ACCOUNT,
      region: "us-east-1",
      checkId: "s3_bucket_public_access_block",
      resourceId: "arn:aws:s3:::invoices",
      status: "open" as const,
      resolvedBy: null,
      verifiedAbsent: false,
      lastSeenAt: before,
      lastScanId: "vsc_1",
      ...overrides,
    };

    return {
      ...base,
      fingerprint: findingFingerprint({
        provider: base.provider,
        accountId: base.accountKey,
        region: base.region,
        checkId: base.checkId,
        resourceId: base.resourceId,
      }),
    };
  };

  const seenAgain = parseScanOutput(
    fixtureOutput({
      findings: [
        { checkId: "s3_bucket_public_access_block", resourceUid: "arn:aws:s3:::invoices" },
      ],
    }),
  ).findings;

  const pass = new Set([
    passKey({
      checkId: "s3_bucket_public_access_block",
      accountId: FIXTURE_ACCOUNT,
      region: "us-east-1",
      resourceId: "arn:aws:s3:::invoices",
    }),
  ]);

  test("a new fingerprint opens a finding; info imports suppressed", () => {
    const findings = parseScanOutput(
      fixtureOutput({
        findings: [
          { checkId: "ec2_a", resourceUid: "i-1", severity: "critical" },
          { checkId: "ec2_b", resourceUid: "i-2", severity: "informational" },
        ],
      }),
    ).findings;

    const plan = planImport({
      scan: scan("partial"),
      findings,
      passes: new Set(),
      known: [],
      candidates: [],
    });

    expect(plan.found).toBe(2);
    expect(plan.ops.map((op) => (op.op === "insert" ? op.suppressed : null))).toEqual([
      false,
      true,
    ]);
  });

  test("a finding a person closed is closed for good: a scan only records the sighting", () => {
    for (const status of ["resolved", "false_positive", "wont_fix"] as const) {
      const plan = planImport({
        scan: scan("full"),
        findings: seenAgain,
        passes: new Set(),
        known: [row({ status, resolvedBy: status === "resolved" ? "member" : null })],
        candidates: [],
      });

      expect(plan.ops).toEqual([{ op: "seen_closed", id: "vfd_1", severity: "high" }]);
      expect(plan.reopened).toBe(0);
    }
  });

  test("a finding a scan closed reopens when a scan finds it again", () => {
    const plan = planImport({
      scan: scan("partial"),
      findings: seenAgain,
      passes: new Set(),
      known: [row({ status: "resolved", resolvedBy: "not_found", verifiedAbsent: true })],
      candidates: [],
    });

    expect(plan.reopened).toBe(1);
    expect(plan.ops[0]).toMatchObject({ op: "seen", reopen: true });
  });

  test("a full scan with an explicit PASS verifies the fix", () => {
    const plan = planImport({
      scan: scan("full"),
      findings: [],
      passes: pass,
      known: [],
      candidates: [row({})],
    });

    expect(plan.ops).toEqual([{ op: "missing", id: "vfd_1", resolve: true, verified: true }]);
    expect(plan.fixed).toBe(1);
  });

  test("a full scan without a PASS resolves but does not verify", () => {
    const plan = planImport({
      scan: scan("full"),
      findings: [],
      passes: new Set(),
      known: [],
      candidates: [row({})],
    });

    expect(plan.ops).toEqual([{ op: "missing", id: "vfd_1", resolve: true, verified: false }]);
    expect(plan.fixed).toBe(0);
  });

  test("a partial scan verifies and resolves nothing", () => {
    const plan = planImport({
      scan: scan("partial"),
      findings: [],
      passes: pass,
      known: [],
      candidates: [row({})],
    });

    expect(plan.ops).toEqual([]);
  });

  test("a finding seen after the scan started, or outside its regions, is not verified", () => {
    const late = planImport({
      scan: scan("full"),
      findings: [],
      passes: pass,
      known: [],
      candidates: [row({ lastSeenAt: new Date(started.getTime() + 1) })],
    });

    expect(late.ops).toEqual([{ op: "missing", id: "vfd_1", resolve: true, verified: false }]);

    const elsewhere = planImport({
      scan: scan("full"),
      findings: [],
      passes: pass,
      known: [],
      candidates: [row({ region: "eu-west-1" })],
    });

    expect(elsewhere.ops).toEqual([]);
  });

  test("a person's close is verified by a full scan's PASS, and stays resolved by the member", () => {
    const plan = planImport({
      scan: scan("full"),
      findings: [],
      passes: pass,
      known: [],
      candidates: [row({ status: "resolved", resolvedBy: "member" })],
    });

    expect(plan.ops).toEqual([{ op: "missing", id: "vfd_1", resolve: false, verified: true }]);
  });
});

describe("the scan job (9.1.5)", () => {
  const T0 = new Date("2026-12-03T00:00:00.000Z").getTime();

  function setup(session: () => Effect.Effect<ScanSession>) {
    const harness = scansHarness({ start: T0, session });

    harness.memory.connections.set("cnx_aws", {
      id: "cnx_aws",
      workspaceId: "wsp_1",
      vendorId: "vnd_aws",
      integration: "aws",
      accountKey: FIXTURE_ACCOUNT,
      status: "active",
      lastError: null,
      scanIntervalMinutes: 1440,
      nextScanAt: new Date(T0),
      lastScanAt: null,
      updatedAt: new Date(T0),
    });

    return { ...harness, wakes: harness.memory.wakes };
  }

  const ready = () =>
    Effect.succeed<ScanSession>({
      ok: true,
      target: { provider: "aws", accountId: FIXTURE_ACCOUNT, regions: ["us-east-1"] },
      credentials,
      expiresAt: new Date(T0 + 10 * HOUR_MS),
    });

  test("one active scan per connection: Scan now during a scan returns the active scan", async () => {
    const { scans, queued } = setup(ready);
    const first = await scans.start("cnx_aws", "manual");
    const second = await scans.start("cnx_aws", "manual");

    expect(first?.active).toBe(false);
    expect(second).toMatchObject({ scanId: first?.scanId, active: true });
    expect(queued).toEqual([first?.scanId ?? ""]);
  });

  test("the tick starts a due connection once and moves it one interval on", async () => {
    const { scans, memory, queued } = setup(ready);

    expect(await scans.tick()).toBe(1);
    expect(await scans.tick()).toBe(0);
    expect(queued).toHaveLength(1);
    expect(memory.connections.get("cnx_aws")?.nextScanAt).toEqual(new Date(T0 + 1440 * 60_000));
    expect([...memory.scans.values()][0]?.trigger).toBe("schedule");
  });

  test("a critical finding, then a full scan that verifies the fix; a partial scan verifies nothing", async () => {
    const { scans, memory, runner, advance } = setup(ready);

    const bucket = {
      checkId: "s3_bucket_public_access_block",
      resourceUid: "arn:aws:s3:::invoices",
      region: "us-east-1",
      severity: "critical",
    };

    runner.push(fixtureOutput({ findings: [bucket] }));

    const first = await scans.start("cnx_aws", "connect");

    expect(await scans.run(first?.scanId ?? "")).toBe("done");

    const [finding] = [...memory.findings.values()];

    expect(finding).toMatchObject({ status: "open", severity: "critical", suppressed: false });
    expect(memory.events.map((event) => event.type)).toEqual([
      "vendor_finding.found",
      "vendor_scan.completed",
    ]);

    // A partial scan with the PASS verifies nothing.
    advance(HOUR_MS);
    runner.push(
      fixtureOutput({
        full: false,
        passes: [{ checkId: bucket.checkId, resourceId: bucket.resourceUid }],
      }),
    );

    const partial = await scans.start("cnx_aws", "manual");

    await scans.run(partial?.scanId ?? "");

    expect(finding).toMatchObject({ status: "open", verifiedAbsent: false });

    // A full scan with the explicit PASS verifies it.
    advance(HOUR_MS);
    runner.push(
      fixtureOutput({
        full: true,
        passes: [{ checkId: bucket.checkId, resourceId: bucket.resourceUid }],
      }),
    );

    const full = await scans.start("cnx_aws", "manual");

    await scans.run(full?.scanId ?? "");

    expect(finding).toMatchObject({
      status: "resolved",
      resolvedBy: "not_found",
      verifiedAbsent: true,
      verifiedScanId: full?.scanId,
    });
    expect(
      memory.events.filter((event) => event.type === "vendor_finding.fix_verified"),
    ).toHaveLength(1);
    expect(memory.scans.get(full?.scanId ?? "")).toMatchObject({
      status: "done",
      coverage: "full",
      fixed: 1,
    });

    // Found again: it reopens.
    advance(HOUR_MS);
    runner.push(fixtureOutput({ findings: [bucket] }));

    const again = await scans.start("cnx_aws", "manual");

    await scans.run(again?.scanId ?? "");

    expect(finding).toMatchObject({ status: "open", verifiedAbsent: false });
    expect(memory.events.at(-2)?.type).toBe("vendor_finding.reopened");
  });

  test("a refused role sets Needs reconnect with one vendor.connection_lost", async () => {
    const { scans, memory, wakes } = setup(() =>
      Effect.succeed<ScanSession>({
        ok: false,
        reason: "credentials",
        code: "assume_failed",
        message: "AWS refused the role.",
      }),
    );

    const first = await scans.start("cnx_aws", "manual");

    expect(await scans.run(first?.scanId ?? "")).toBe("needs_reconnect");

    const connection = memory.connections.get("cnx_aws");

    expect(connection).toMatchObject({
      status: "needs_reconnect",
      lastError: "AWS refused the role.",
    });
    expect(memory.scans.get(first?.scanId ?? "")).toMatchObject({
      status: "failed",
      errorCode: "credentials",
    });
    expect(memory.events).toEqual([
      expect.objectContaining({
        type: "vendor.connection_lost",
        subjectId: "vnd_aws",
        payload: { connectionId: "cnx_aws", integration: "aws", code: "assume_failed" },
      }),
    ]);
    expect(wakes()).toBe(1);

    // A connection that needs a reconnect is not due, so no second event follows.
    expect(await scans.tick()).toBe(0);
    expect(memory.events).toHaveLength(1);

    // Its scans stop until a reconnect: Scan now queues nothing.
    expect(await scans.start("cnx_aws", "manual")).toBeNull();
  });

  test("a paused connection queues no scan", async () => {
    const { scans, memory, queued } = setup(ready);
    const connection = memory.connections.get("cnx_aws");

    if (connection) connection.status = "paused";

    expect(await scans.start("cnx_aws", "manual")).toBeNull();
    expect(queued).toEqual([]);
  });

  test("a paused scan check (ADR 0057) starts no scan; due connections stay due until resume", async () => {
    const { scans, memory, queued } = setup(ready);

    memory.paused.add("wsp_1");

    expect(await scans.tick()).toBe(0);
    await expect(scans.start("cnx_aws", "manual")).rejects.toBeInstanceOf(ScansPaused);
    expect(queued).toEqual([]);
    expect(memory.connections.get("cnx_aws")?.nextScanAt).toEqual(new Date(T0));

    memory.paused.delete("wsp_1");

    expect(await scans.tick()).toBe(1);
    expect(queued).toHaveLength(1);
  });

  test("without a scanner the scan fails with scanner_unavailable and the next comes on time", async () => {
    const { scans, memory, runner } = setup(ready);

    runner.push(new ScanRunnerError({ code: "scanner_unavailable", message: "No sandbox." }));

    const first = await scans.start("cnx_aws", "manual");

    expect(await scans.run(first?.scanId ?? "")).toBe("failed");
    expect(memory.scans.get(first?.scanId ?? "")).toMatchObject({
      status: "failed",
      errorCode: "scanner_unavailable",
    });
    expect(memory.connections.get("cnx_aws")?.nextScanAt).toEqual(new Date(T0 + 1440 * 60_000));
  });

  test("a scan whose lease ended fails, and the tick starts the next one later", async () => {
    const { scans, memory, advance } = setup(ready);
    const first = await scans.start("cnx_aws", "manual");

    await Effect.runPromise(
      memory.store.claim(first?.scanId ?? "", new Date(T0), new Date(T0 + 60_000)),
    );
    advance(2 * 60_000);
    await scans.tick();

    expect(memory.scans.get(first?.scanId ?? "")).toMatchObject({
      status: "failed",
      errorCode: "lease_expired",
    });
  });

  test("credentials never reach the job's data, the store or the events", async () => {
    const { scans, memory, runner, queued } = setup(ready);

    runner.push(fixtureOutput({ findings: [{ checkId: "ec2_a", resourceUid: "i-1" }] }));

    const first = await scans.start("cnx_aws", "manual");

    await scans.run(first?.scanId ?? "");

    const stored = JSON.stringify({
      queued,
      scans: [...memory.scans.values()],
      findings: [...memory.findings.values()],
      events: memory.events,
      runs: runner.runs,
    });

    expect(stored).not.toContain(credentials.secretAccessKey);
    expect(stored).not.toContain(credentials.sessionToken);
  });

  test("Scan now: a member's active workspace connection queues; others are refused", async () => {
    const { scans, memory, queued } = setup(ready);
    const member = { userId: "usr_1", activeWorkspaceId: "wsp_1" };

    memory.members.add("wsp_1:usr_1");

    const started = await scans.scanNow(member, "cnx_aws");

    expect(started).toMatchObject({ active: false });
    expect(queued).toEqual([started.scan_id]);

    await expect(
      scans.scanNow({ userId: "usr_2", activeWorkspaceId: "wsp_1" }, "cnx_aws"),
    ).rejects.toMatchObject({ _tag: "NoActiveWorkspace" });
    await expect(scans.scanNow(member, "cnx_gone")).rejects.toMatchObject({ _tag: "NotFound" });

    const connection = memory.connections.get("cnx_aws");

    if (connection) connection.status = "paused";

    await expect(scans.scanNow(member, "cnx_aws")).rejects.toMatchObject({
      _tag: "Invalid",
      message: "This connection is paused.",
    });

    if (connection) Object.assign(connection, { status: "active", userId: "usr_1" });

    await expect(scans.scanNow(member, "cnx_aws")).rejects.toMatchObject({ _tag: "NotFound" });
  });
});
