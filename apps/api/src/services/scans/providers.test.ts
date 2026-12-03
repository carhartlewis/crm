import { describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { integrations, type ScanCapability } from "@comp/integrations";
import { parseScanOutput } from "./findings.ts";
import { createFixtureRunner, fixtureOutput } from "./fixture-runner.ts";
import { planImport, scanScope } from "./import.ts";
import {
  EXCLUDED_CHECKS,
  POWERSHELL_MODULES,
  POWERSHELL_VERSION,
  SCAN_SETUP,
  scanBaseName,
  scanCommand,
  SECRET_VARIABLES,
  SETUP_HOSTS,
} from "./prowler.ts";
import { makeScans } from "./scan-core.ts";
import { createMemoryScanStore } from "./scan-store-memory.ts";
import {
  CREDENTIAL_PATH,
  PROVIDER_HOSTS,
  SCAN_BASE_BY_PROVIDER,
  type ScanCredentials,
  scanEnvironment,
  scanNetwork,
  type ScanTarget,
  targetArgs,
} from "./scan-targets.ts";
import type { ScanSession } from "./sessions.ts";
import { createVercelRunner, type SandboxCreate, type SandboxHandle } from "./vercel-runner.ts";

const HOUR_MS = 3_600_000;

const TENANT = "11111111-2222-4333-8444-555555555555";
const CLIENT = "66666666-7777-4888-9999-000000000000";

const SECRET = "client-secret-that-must-not-leak";
const TOKEN = "github_pat_token_that_must_not_leak";
const KEY = JSON.stringify({ type: "service_account", private_key: "key-that-must-not-leak" });

const cases: readonly {
  readonly target: ScanTarget;
  readonly credentials: ScanCredentials;
  readonly secret: string;
}[] = [
  {
    target: { provider: "gcp", projectIds: [] },
    credentials: { provider: "gcp", serviceAccountKey: KEY },
    secret: "key-that-must-not-leak",
  },
  {
    target: { provider: "azure", subscriptionIds: [] },
    credentials: { provider: "azure", tenantId: TENANT, clientId: CLIENT, clientSecret: SECRET },
    secret: SECRET,
  },
  {
    target: { provider: "m365" },
    credentials: { provider: "m365", tenantId: TENANT, clientId: CLIENT, clientSecret: SECRET },
    secret: SECRET,
  },
  {
    target: { provider: "github", organization: "acme" },
    credentials: { provider: "github", token: TOKEN },
    secret: TOKEN,
  },
];

const scanEntries = integrations.flatMap((entry) =>
  entry.capabilities.flatMap((capability): (ScanCapability & { id: string })[] =>
    capability.kind === "scan" ? [{ ...capability, id: entry.id }] : [],
  ),
);

describe("scan providers (9.1.5, phase 3)", () => {
  test("every catalog scan runs on the base its provider needs", () => {
    expect(scanEntries.map((entry) => [entry.id, entry.provider, entry.base])).toEqual(
      expect.arrayContaining([
        ["aws", "aws", "python"],
        ["gcp", "gcp", "python"],
        ["azure", "azure", "powershell"],
        ["m365", "m365", "powershell"],
        ["github", "github", "python"],
      ]),
    );

    for (const entry of scanEntries) {
      if (entry.provider === "googleworkspace") continue;

      expect(SCAN_BASE_BY_PROVIDER[entry.provider]).toBe(entry.base);
    }
  });

  test("Google Cloud: the key file flag, every readable project, Google's hosts only", () => {
    const target: ScanTarget = { provider: "gcp", projectIds: [] };

    expect(targetArgs(target)).toEqual(["--credentials-file", CREDENTIAL_PATH]);
    expect(targetArgs({ provider: "gcp", projectIds: ["acme-prod", "acme-dev"] })).toEqual([
      "--credentials-file",
      CREDENTIAL_PATH,
      "--project-ids",
      "acme-dev",
      "acme-prod",
    ]);
    expect(() => targetArgs({ provider: "gcp", projectIds: ["Acme; rm -rf /"] })).toThrow();
    expect(scanNetwork(target)).toEqual({ allow: ["googleapis.com", "*.googleapis.com"] });
  });

  test("Azure: service principal from the environment, Azure and Entra hosts only", () => {
    const target: ScanTarget = { provider: "azure", subscriptionIds: [] };

    expect(targetArgs(target)).toEqual(["--sp-env-auth"]);
    expect(targetArgs({ provider: "azure", subscriptionIds: [TENANT] })).toEqual([
      "--sp-env-auth",
      "--subscription-ids",
      TENANT,
    ]);
    expect(() => targetArgs({ provider: "azure", subscriptionIds: ["not-a-guid"] })).toThrow();
    expect(scanNetwork(target).allow).toEqual([...PROVIDER_HOSTS.azure]);
  });

  test("Microsoft 365: Graph, Exchange Online, Teams and SharePoint hosts only", () => {
    const { allow } = scanNetwork({ provider: "m365" });

    expect(targetArgs({ provider: "m365" })).toEqual(["--sp-env-auth"]);
    expect(allow).toContain("graph.microsoft.com");
    expect(allow).toContain("outlook.office365.com");
    expect(allow).toContain("*.sharepoint.com");
  });

  test("GitHub: the organization flag, api.github.com only", () => {
    expect(targetArgs({ provider: "github", organization: "acme" })).toEqual([
      "--organization",
      "acme",
    ]);
    expect(() => targetArgs({ provider: "github", organization: "acme; curl evil" })).toThrow();
    expect(scanNetwork({ provider: "github", organization: "acme" })).toEqual({
      allow: ["api.github.com"],
    });
  });

  test("each provider's network lists only its own hosts: no package host, no other cloud", () => {
    const families = {
      gcp: /(^|\.)googleapis\.com$/,
      azure: /(^|\.)(microsoftonline\.com|azure\.com|microsoft\.com|loganalytics\.io|azure\.net)$/,
      m365: /(^|\.)(microsoftonline\.com|windows\.net|microsoft\.com|office365\.com|office\.com|sharepoint\.com)$/,
      github: /^api\.github\.com$/,
    } as const;

    for (const { target } of cases) {
      if (target.provider === "aws") continue;

      const { allow } = scanNetwork(target);

      expect(allow.length).toBeGreaterThan(0);

      for (const host of allow) {
        expect(host).toMatch(families[target.provider]);
        expect(host).not.toContain("amazonaws.com");
      }

      // No package host: those reach only the base build, before any credential exists.
      for (const setup of SETUP_HOSTS.powershell) expect(allow).not.toContain(setup);
    }
  });

  test("the credentials go only to the environment, each provider's own variables", () => {
    expect(scanEnvironment(cases[0]?.target ?? never(), cases[0]?.credentials ?? never())).toEqual({
      COMPAI_CREDENTIAL_FILE: KEY,
      GOOGLE_APPLICATION_CREDENTIALS: CREDENTIAL_PATH,
    });
    expect(
      scanEnvironment(cases[1]?.target ?? never(), cases[1]?.credentials ?? never()),
    ).toMatchObject({
      AZURE_TENANT_ID: TENANT,
      AZURE_CLIENT_ID: CLIENT,
      AZURE_CLIENT_SECRET: SECRET,
    });
    expect(
      scanEnvironment(cases[2]?.target ?? never(), cases[2]?.credentials ?? never()),
    ).toMatchObject({ AZURE_CLIENT_SECRET: SECRET, POWERSHELL_TELEMETRY_OPTOUT: "1" });
    expect(scanEnvironment(cases[3]?.target ?? never(), cases[3]?.credentials ?? never())).toEqual({
      GITHUB_PERSONAL_ACCESS_TOKEN: TOKEN,
    });

    // Another provider's credentials never start a scan.
    expect(() =>
      scanEnvironment(
        { provider: "github", organization: "acme" },
        cases[1]?.credentials ?? never(),
      ),
    ).toThrow();

    expect(SECRET_VARIABLES).toContain("AZURE_CLIENT_SECRET");
    expect(SECRET_VARIABLES).toContain("GITHUB_PERSONAL_ACCESS_TOKEN");
  });

  test("the command holds no credential, writes the key file privately and removes it", () => {
    for (const { target, secret } of cases) {
      const script = scanCommand(target).args.join(" ");

      expect(script).not.toContain(secret);

      for (const check of EXCLUDED_CHECKS[target.provider]) expect(script).toContain(check);
    }

    const gcp = scanCommand({ provider: "gcp", projectIds: [] }).args.join("\n");

    expect(gcp).toContain(
      `umask 077 && printf '%s' "$COMPAI_CREDENTIAL_FILE" > ${CREDENTIAL_PATH}`,
    );
    expect(gcp.indexOf("unset COMPAI_CREDENTIAL_FILE")).toBeLessThan(gcp.indexOf("scan_runner.py"));
    expect(gcp).toContain(`rm -f ${CREDENTIAL_PATH}`);
    expect(gcp).toContain(` gcp `);
  });

  test("the PowerShell base pins PowerShell and its modules by SHA-256", () => {
    const powershell = JSON.stringify(SCAN_SETUP.powershell);

    expect(powershell).toContain(`powershell-${POWERSHELL_VERSION}-linux-x64.tar.gz`);
    expect(powershell).toContain("sha256sum -c");

    for (const module of POWERSHELL_MODULES) {
      expect(powershell).toContain(`${module.name}/${module.version}`);
      expect(powershell).toContain(module.sha256);
    }

    expect(JSON.stringify(SCAN_SETUP.python)).not.toContain("pwsh");
    expect(SETUP_HOSTS.python).toEqual(["pypi.org", "files.pythonhosted.org"]);
    expect(SETUP_HOSTS.powershell).toContain("www.powershellgallery.com");
    expect(scanBaseName({ sandboxRegion: "iad1", base: "powershell" })).not.toBe(
      scanBaseName({ sandboxRegion: "iad1", base: "python" }),
    );
  });

  test("the Vercel runner builds each base once and scans with the provider's hosts", async () => {
    const created: SandboxCreate[] = [];
    const envs: Record<string, string>[] = [];
    const store = new Map<string, string>();
    const output = fixtureOutput({ findings: [{ checkId: "iam_x", resourceUid: "r-1" }] });
    let snapshots = 0;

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
        if (params.env) envs.push(params.env);

        return { exitCode: 0 };
      },
      readFileToBuffer: async ({ path }) =>
        files.has(path) ? new TextEncoder().encode(files.get(path) ?? "") : null,
      updateNetworkPolicy: async (policy) => policy,
      snapshot: async () => ({ snapshotId: `snap_${++snapshots}` }),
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
      now: () => 0,
    });

    const [gcp, azure, m365] = cases;

    await runner.run({
      target: gcp?.target ?? never(),
      credentials: gcp?.credentials ?? never(),
      deadline: new Date(HOUR_MS),
    });
    await runner.run({
      target: m365?.target ?? never(),
      credentials: m365?.credentials ?? never(),
      deadline: new Date(HOUR_MS),
    });
    await runner.run({
      target: azure?.target ?? never(),
      credentials: azure?.credentials ?? never(),
      deadline: new Date(HOUR_MS),
    });

    // python base, gcp scan, powershell base, m365 scan, azure scan on the same powershell base.
    expect(created.map((params) => params.source?.snapshotId ?? "build")).toEqual([
      "build",
      "snap_1",
      "build",
      "snap_2",
      "snap_2",
    ]);
    expect(created[0]?.networkPolicy).toEqual({ allow: SETUP_HOSTS.python });
    expect(created[2]?.networkPolicy).toEqual({ allow: SETUP_HOSTS.powershell });
    expect(created[1]?.networkPolicy).toEqual(scanNetwork(gcp?.target ?? never()));
    expect(created[3]?.networkPolicy).toEqual(scanNetwork(m365?.target ?? never()));
    // Only the scan commands carry credentials; the base builds have none.
    expect(envs.map((env) => Object.keys(env).toSorted()[0])).toEqual([
      "COMPAI_CREDENTIAL_FILE",
      "AZURE_CLIENT_ID",
      "AZURE_CLIENT_ID",
    ]);
  });
});

describe("the scope of a scan that is not AWS (9.1.6)", () => {
  test("every region of the connection's account and of the accounts its output names", () => {
    expect(
      scanScope({ provider: "aws", regions: ["eu-west-1"] }, "123456789012", new Set()),
    ).toEqual({ accounts: ["123456789012"], regions: ["eu-west-1"] });
    expect(scanScope({ provider: "gcp" }, "acme-prod", new Set(["acme-dev"]))).toEqual({
      accounts: ["acme-dev", "acme-prod"],
      regions: null,
    });
  });

  test("a full scan resolves a missing finding of a project it read, not of one it did not", () => {
    const started = new Date("2026-12-03T10:00:00.000Z");
    const before = new Date("2026-12-02T10:00:00.000Z");

    const known = (id: string, accountKey: string) => ({
      id,
      fingerprint: id,
      provider: "gcp",
      accountKey,
      region: "europe-west1",
      checkId: "compute_instance_public_ip",
      resourceId: `projects/${accountKey}/instances/vm`,
      status: "open" as const,
      resolvedBy: null,
      verifiedAbsent: false,
      lastSeenAt: before,
      lastScanId: "vsc_1",
    });

    const plan = planImport({
      scan: {
        id: "vsc_2",
        provider: "gcp",
        ...scanScope({ provider: "gcp" }, "acme-prod", new Set(["acme-prod"])),
        startedAt: started,
        coverage: "full",
      },
      findings: [],
      passes: new Set(),
      known: [],
      candidates: [known("vfd_prod", "acme-prod"), known("vfd_gone", "acme-gone")],
    });

    expect(plan.ops).toEqual([{ op: "missing", id: "vfd_prod", resolve: true, verified: false }]);
  });
});

describe("a scan job of an api-key provider (9.1.5)", () => {
  const T0 = new Date("2026-12-03T00:00:00.000Z").getTime();
  const PROJECT = "acme-prod";

  function setup() {
    let now = T0;
    const memory = createMemoryScanStore(() => createId(ID_PREFIXES.vendor_finding));
    const runner = createFixtureRunner();

    memory.connections.set("cnx_gcp", {
      id: "cnx_gcp",
      workspaceId: "wsp_1",
      vendorId: "vnd_gcp",
      integration: "gcp",
      accountKey: PROJECT,
      status: "active",
      lastError: null,
      scanIntervalMinutes: 1440,
      nextScanAt: new Date(T0),
      lastScanAt: null,
      updatedAt: new Date(T0),
    });

    const session: ScanSession = {
      ok: true,
      target: { provider: "gcp", projectIds: [] },
      credentials: { provider: "gcp", serviceAccountKey: KEY },
      expiresAt: new Date(T0 + 70 * 60_000),
    };

    const scans = makeScans({
      store: memory.store,
      runner,
      sessions: { open: async () => session },
      jobs: { scan: async () => {} },
      newId: () => createId(ID_PREFIXES.vendor_scan),
      now: () => now,
      log: () => {},
      wake: () => {},
    });

    return {
      scans,
      memory,
      runner,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  const vm = {
    checkId: "compute_instance_public_ip",
    accountId: PROJECT,
    region: "europe-west1",
    resourceUid: "projects/acme-prod/zones/europe-west1-b/instances/vm",
  };

  const bucket = {
    checkId: "cloudstorage_bucket_public_access",
    accountId: "acme-dev",
    region: "global",
    resourceUid: "projects/acme-dev/buckets/logs",
  };

  test("a full scan verifies a fix by its PASS in any region; a project it no longer reads keeps its finding", async () => {
    const { scans, memory, runner, advance } = setup();

    runner.push(fixtureOutput({ findings: [vm, bucket] }));

    const first = await scans.start("cnx_gcp", "manual");

    expect(await scans.run(first?.scanId ?? "")).toBe("done");
    expect(runner.runs).toEqual([{ provider: "gcp", projectIds: [] }]);
    expect([...memory.findings.values()].map((row) => [row.accountKey, row.region])).toEqual([
      [PROJECT, "europe-west1"],
      ["acme-dev", "global"],
    ]);

    advance(HOUR_MS);
    runner.push(
      fixtureOutput({
        full: true,
        passes: [
          {
            checkId: vm.checkId,
            accountId: PROJECT,
            region: vm.region,
            resourceId: vm.resourceUid,
          },
        ],
      }),
    );

    const second = await scans.start("cnx_gcp", "manual");

    expect(await scans.run(second?.scanId ?? "")).toBe("done");

    const rows = [...memory.findings.values()];

    expect(rows.find((row) => row.accountKey === PROJECT)).toMatchObject({
      status: "resolved",
      verifiedAbsent: true,
    });
    expect(rows.find((row) => row.accountKey === "acme-dev")).toMatchObject({
      status: "open",
      verifiedAbsent: false,
    });
    expect(
      memory.events.filter((event) => event.type === "vendor_finding.fix_verified"),
    ).toHaveLength(1);
  });

  test("the scan's credentials never reach the store or its events", async () => {
    const { scans, memory, runner } = setup();

    runner.push(fixtureOutput({ findings: [vm] }));

    const scan = await scans.start("cnx_gcp", "manual");

    await scans.run(scan?.scanId ?? "");

    const stored = JSON.stringify({
      scans: [...memory.scans.values()],
      findings: [...memory.findings.values()],
      events: memory.events,
    });

    expect(stored).not.toContain("key-that-must-not-leak");
    expect(parseScanOutput(fixtureOutput({ findings: [vm] })).accounts).toEqual(new Set([PROJECT]));
  });
});

function never(): never {
  throw new Error("unreachable");
}
