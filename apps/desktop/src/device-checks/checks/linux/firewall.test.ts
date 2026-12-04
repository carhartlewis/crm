import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  FIREWALL_COMMAND,
  FIREWALL_READS,
  FIREWALL_TIMEOUT_MS,
  FIREWALLD_ZONE_COMMAND,
  linuxFirewall,
  parseFirewall,
  parseUfwConfig,
  UFW_CONFIG_COMMAND,
  UFW_CONFIG_PATH,
} from "./firewall.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/** `ufw status` on a machine whose firewall is on, with one rule. */
const UFW_ACTIVE = `Status: active

To                         Action      From
--                         ------      ----
22/tcp                     ALLOW       Anywhere
22/tcp (v6)                ALLOW       Anywhere (v6)

`;

const UFW_INACTIVE = `Status: inactive

`;

/** `ufw status` run without the privileges it needs. */
const UFW_NOT_ROOT = "ERROR: You need to be root to run this script\n";

/** `/etc/ufw/ufw.conf` on a machine whose firewall is on. */
const UFW_CONFIG_ON = `# /etc/ufw/ufw.conf
#
ENABLED=yes
LOGLEVEL=low
IPV6=yes
`;

/** The same file after `ufw disable`. */
const UFW_CONFIG_OFF = `# /etc/ufw/ufw.conf
ENABLED=no
`;

/** `firewall-cmd --state` answers these two, and exits 252 for the second. */
const FIREWALLD_RUNNING = "running\n";

const FIREWALLD_STOPPED = "not running\n";

/** `nft list ruleset` with a chain hooked to input that drops by default. */
const NFT_RULESET = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy drop;
\t}
}
`;

/** A table with no chain and no rule: nothing filters. */
const NFT_TABLE_ONLY = `table inet filter {
}
`;

/** A chain that no hook reaches, so nothing it holds can filter. */
const NFT_UNHOOKED_CHAIN = `table inet filter {
\tchain input {
\t}
}
`;

/** A hooked chain that accepts everything and holds no rule: nothing filters. */
const NFT_HOOKED_ACCEPT_NO_RULES = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t}
}
`;

/** A hooked chain that accepts by default and only ends early: nothing is filtered. */
const NFT_ACCEPT_RULE = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\ttcp dport 22 accept
\t}
}
`;

/** A hooked chain that drops one port and accepts the rest. */
const NFT_DROP_RULE = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\ttcp dport 22 drop
\t}
}
`;

/** A hooked chain whose only rules count and write: they change no packet's fate. */
const NFT_COUNTER_ONLY = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tcounter
\t\tlog prefix "nft: "
\t}
}
`;

/** A drop rule in a chain that no hook reaches and no jump names: it filters nothing. */
const NFT_UNHOOKED_RULE = `table inet filter {
\tchain stray {
\t\ttcp dport 22 drop
\t}
}
`;

/** A hooked chain that jumps into a chain that drops by default. */
const NFT_JUMPED_DROP = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tjump guarded
\t}

\tchain guarded {
\t\ttype filter hook forward priority filter; policy drop;
\t}
}
`;

/** The same chain name in two families, where only the ip one drops. */
const NFT_TWO_FAMILIES = `table ip filter {
\tchain FORWARD {
\t\ttype filter hook forward priority filter; policy drop;
\t}
}
table ip6 filter {
\tchain FORWARD {
\t\ttype filter hook forward priority filter; policy accept;
\t\tcounter
\t}
}
`;

/** A rule whose comment names a verdict the rule does not use. */
const NFT_COMMENT_ONLY = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tcounter accept comment "drop handled upstream"
\t}
}
`;

/** A rule whose log prefix names a verdict the rule does not use. */
const NFT_LOG_PREFIX = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tlog prefix "drop candidate: "
\t}
}
`;

/** A rule whose set name starts with a verdict word: the rule only counts, nothing drops. */
const NFT_SET_NAME = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tip saddr @drop-candidates counter
\t}
}
`;

/** The same set name on a rule that really drops. */
const NFT_SET_NAME_DROP = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tip saddr @drop-candidates drop
\t}
}
`;

/** Two tables in one family, where the like-named chain that drops is unreachable. */
const NFT_OTHER_TABLE = `table ip filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t}
}
table ip extra {
\tchain input {
\t\tdrop
\t}
}
`;

function succeeded(stdout: string, exitCode = 0, stderr = ""): ExecOutcome {
  return {
    stdout,
    stderr,
    exitCode,
    durationMs: 15,
    error: exitCode === 0 ? undefined : "failed",
  };
}

function notFound(): ExecOutcome {
  return {
    stdout: "",
    stderr: "",
    exitCode: null,
    error: "not_found",
    durationMs: 0,
  };
}

/** What the runner returns when a tool writes a permission error to stderr and exits 1. */
function denied(stderr: string): ExecOutcome {
  return {
    stdout: "",
    stderr,
    exitCode: 1,
    error: "permission_denied",
    durationMs: 18,
  };
}

function contextFor(exec: ExecRunner): CheckContext {
  return {
    exec,
    now: () => new Date(OBSERVED_AT),
    signal: new AbortController().signal,
    platform: "linux",
    env: {},
  };
}

/**
 * A host whose firewall tools answer as the map says.
 *
 * The firewalld map is keyed by the query: `state`, `default`, `active`, or a zone name for its
 * `--get-target`.
 */
function hostExec(options: {
  ufw?: ExecOutcome;
  config?: ExecOutcome;
  firewalld?: Readonly<Record<string, ExecOutcome>>;
  nft?: ExecOutcome;
}): ExecRunner {
  return async (command, args) => {
    if (command === "/usr/sbin/ufw") return options.ufw ?? notFound();

    if (command === UFW_CONFIG_PATH) return options.config ?? notFound();

    if (command === "/usr/sbin/nft") return options.nft ?? notFound();

    if (command !== "/usr/bin/firewall-cmd") return notFound();

    const answers = options.firewalld;

    if (answers === undefined) return notFound();

    const flag = args[0] ?? "";

    const key = flag.startsWith("--zone=")
      ? flag.slice("--zone=".length)
      : flag === "--get-default-zone"
        ? "default"
        : flag === "--get-active-zones"
          ? "active"
          : "state";

    return answers[key] ?? notFound();
  };
}

/** A running firewalld whose one active zone filters what its rules do not accept. */
const FIREWALLD_FILTERING = {
  state: succeeded("running\n"),
  default: succeeded("public\n"),
  active: succeeded("public\n  interfaces: enp0s3\n"),
  public: succeeded("default\n"),
} as const;

describe("parseFirewall", () => {
  it("reports pass for ufw active", () => {
    const result = parseFirewall("ufw", "/usr/sbin/ufw status", succeeded(UFW_ACTIVE), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("firewall");
    expect(result.evidence.command).toBe("/usr/sbin/ufw status");
  });

  it("reports fail for ufw inactive", () => {
    const result = parseFirewall(
      "ufw",
      "/usr/sbin/ufw status",
      succeeded(UFW_INACTIVE),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports unknown with the matching reason when ufw needs root", () => {
    const result = parseFirewall("ufw", "/usr/sbin/ufw status", denied(UFW_NOT_ROOT), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown for ufw output it does not recognize", () => {
    const result = parseFirewall(
      "ufw",
      "/usr/sbin/ufw status",
      succeeded("ERROR: Could not load iptables\n", 1),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports pass and fail for firewalld's two answers, including its non-zero exit", () => {
    const running = parseFirewall(
      "firewall-cmd",
      "/usr/bin/firewall-cmd --state",
      succeeded(FIREWALLD_RUNNING),
      OBSERVED_AT,
    );

    const stopped = parseFirewall(
      "firewall-cmd",
      "/usr/bin/firewall-cmd --state",
      succeeded(FIREWALLD_STOPPED, 252),
      OBSERVED_AT,
    );

    expect(running.status).toBe("pass");
    expect(stopped.status).toBe("fail");
    expect(stopped.evidence.exitCode).toBe(252);
  });

  it("reports pass for a non-empty nft ruleset", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_RULESET),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
  });

  it("reports fail for an empty nft ruleset, which is a measurement", () => {
    const result = parseFirewall("nft", "/usr/sbin/nft list ruleset", succeeded(""), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
    expect(result.evidence.stdout).toBe("");
  });

  it("reports fail for a table with no chain, which filters nothing", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_TABLE_ONLY),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("reports fail for a chain that no hook reaches", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_UNHOOKED_CHAIN),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("reports fail for a hooked chain that accepts everything and holds no rule", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_HOOKED_ACCEPT_NO_RULES),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports fail for a hooked chain that only accepts, which filters nothing", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_ACCEPT_RULE),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("reports pass for a hooked chain that drops a port", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_DROP_RULE),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
  });

  it("reports fail for a hooked chain whose rules only count and write", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_COUNTER_ONLY),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("reports fail for a drop rule in a chain nothing reaches", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_UNHOOKED_RULE),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("reports pass for a hooked chain that jumps into a chain that drops", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_JUMPED_DROP),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
  });

  it("reads each family's chain of the same name on its own", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_TWO_FAMILIES),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
  });

  it("does not read a comment as a verdict", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_COMMENT_ONLY),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("does not read a log prefix as a verdict", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_LOG_PREFIX),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("does not read a set name as a drop verdict", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_SET_NAME),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("still reads a real drop beside a set name", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_SET_NAME_DROP),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
  });

  it("does not read a named counter as a drop", () => {
    const ruleset = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tcounter name drop-packets
\t}
}
`;

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("still reads a real drop beside a named counter", () => {
    const ruleset = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tcounter name drop-packets drop
\t}
}
`;

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
  });

  it("does not read queue bypass as filtering", () => {
    const ruleset = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tqueue bypass
\t}
}
`;

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reads a plain queue to userspace as filtering", () => {
    const ruleset = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tqueue num 0-3
\t}
}
`;

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
  });

  it("does not read a chain name as a verdict", () => {
    const ruleset = `table inet filter {
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tjump drop
\t}

\tchain drop {
\t\tcounter
\t}
}
`;

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("does not reach into another table's chain of the same name", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(NFT_OTHER_TABLE),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
  });

  it("reports unknown, not fail, when nft could not read the ruleset", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded("", 1),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
  });

  it("reports unknown with the matching reason when nft is denied", () => {
    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      denied("Error: Could not process rule: Operation not permitted\n"),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown when a single tool prints nothing", () => {
    const result = parseFirewall("ufw", "/usr/sbin/ufw status", succeeded(""), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });
});

describe("parseUfwConfig", () => {
  it("reports pass and fail from the world-readable configuration", () => {
    const on = parseUfwConfig(succeeded(UFW_CONFIG_ON), OBSERVED_AT);
    const off = parseUfwConfig(succeeded(UFW_CONFIG_OFF), OBSERVED_AT);

    expect(on.status).toBe("pass");
    expect(on.reason).toBe("enabled");
    expect(off.status).toBe("fail");
    expect(off.reason).toBe("disabled");
    expect(on.evidence.command).toBe(UFW_CONFIG_COMMAND);
    expect(on.evidence.exitCode).toBe(0);
  });

  it("stays unknown for a file that is missing, denied or does not say", () => {
    const missing = parseUfwConfig(
      {
        stdout: "",
        stderr: "cat: /etc/ufw/ufw.conf: No such file or directory\n",
        exitCode: 1,
        error: "failed",
        durationMs: 9,
      },
      OBSERVED_AT,
    );

    const deniedFile = parseUfwConfig(
      denied("cat: /etc/ufw/ufw.conf: Permission denied\n"),
      OBSERVED_AT,
    );

    const silent = parseUfwConfig(succeeded("# nothing here\n"), OBSERVED_AT);

    expect(missing.status).toBe("unknown");
    expect(deniedFile.status).toBe("unknown");
    expect(deniedFile.reason).toBe("permission_denied");
    expect(silent.status).toBe("unknown");
    expect(silent.reason).toBe("unrecognized_output");
  });
});

describe("nft evidence", () => {
  it("records a ruleset that does not fit as the chains the verdict rests on", () => {
    const noise = Array.from(
      { length: 60 },
      (_, index) => `\t\tcounter comment "rule ${index} padding padding padding"`,
    ).join("\n");

    const ruleset = `table inet filter {\n\tchain input {\n\t\ttype filter hook input priority filter; policy drop;\n${noise}\n\t}\n}\n`;

    expect(ruleset.length).toBeGreaterThan(2000);

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
    expect(result.evidence.stdout.length).toBeLessThanOrEqual(2000);

    // The summary is what the server parses, so it has to yield the same verdict on its own.
    const again = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(result.evidence.stdout),
      OBSERVED_AT,
    );

    expect(again.status).toBe("pass");
  });

  it("keeps the hook and the one jump that reaches a deciding chain", () => {
    const jumps = Array.from({ length: 300 }, (_, index) => `\t\tjump port-${index}`).join("\n");

    const ruleset = `table inet filter {\n\tchain input {\n\t\ttype filter hook input priority filter; policy accept;\n${jumps}\n\t\tjump guarded\n\t}\n\n\tchain guarded {\n\t\treject\n\t}\n}\n`;

    expect(ruleset.length).toBeGreaterThan(2000);

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
    expect(result.evidence.stdout.length).toBeLessThanOrEqual(2000);
    expect(result.evidence.stdout).toContain("hook input");
    expect(result.evidence.stdout).toContain("jump guarded");
    expect(result.evidence.stdout).toContain("reject");

    // The hook that was kept must still reach the reject the summary kept.
    const again = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(result.evidence.stdout),
      OBSERVED_AT,
    );

    expect(again.status).toBe("pass");
  });

  it("keeps the hook and the jump when a long blocklist fills the budget", () => {
    const drops = Array.from(
      { length: 120 },
      (_, index) => `\t\ttcp dport ${2000 + index} drop`,
    ).join("\n");

    const ruleset = `table inet filter {\n\tchain input {\n\t\ttype filter hook input priority filter; policy accept;\n\t\tjump blocklist\n\t}\n\n\tchain blocklist {\n${drops}\n\t}\n}\n`;

    expect(ruleset.length).toBeGreaterThan(2000);

    const result = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(ruleset),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
    expect(result.evidence.stdout.length).toBeLessThanOrEqual(2000);
    expect(result.evidence.stdout).toContain("hook input");
    expect(result.evidence.stdout).toContain("jump blocklist");

    // Without the hook and the jump the server cannot reach the blocklist, and it would store
    // unknown for a pass the agent measured.
    const again = parseFirewall(
      "nft",
      "/usr/sbin/nft list ruleset",
      succeeded(result.evidence.stdout),
      OBSERVED_AT,
    );

    expect(again.status).toBe("pass");
  });
});

describe("linuxFirewall.run", () => {
  it("reads the ufw configuration when ufw status needs root", async () => {
    const calls: string[] = [];

    const exec = hostExec({
      ufw: denied(UFW_NOT_ROOT),
      config: succeeded(UFW_CONFIG_ON),
    });

    const result = await linuxFirewall.run(
      contextFor(async (command, args, options) => {
        calls.push(command);

        return exec(command, args, options);
      }),
    );

    expect(calls).toEqual(["/usr/sbin/ufw", UFW_CONFIG_PATH]);
    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.evidence.command).toBe(UFW_CONFIG_COMMAND);
  });

  it("reports a measured off from the configuration when ufw status needs root", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          ufw: denied(UFW_NOT_ROOT),
          config: succeeded(UFW_CONFIG_OFF),
        }),
      ),
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
    expect(result.evidence.command).toBe(UFW_CONFIG_COMMAND);
  });

  it("stays unknown when the configuration is missing and no manager answers", async () => {
    const result = await linuxFirewall.run(contextFor(hostExec({ ufw: denied(UFW_NOT_ROOT) })));

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("does not read the configuration when ufw status answered", async () => {
    const calls: string[] = [];

    const exec = hostExec({ ufw: succeeded(UFW_ACTIVE) });

    const result = await linuxFirewall.run(
      contextFor(async (command, args, options) => {
        calls.push(command);

        return exec(command, args, options);
      }),
    );

    expect(calls).toEqual(["/usr/sbin/ufw"]);
    expect(result.status).toBe("pass");
  });

  it("tries ufw, then the manager that is installed", async () => {
    const result = await linuxFirewall.run(
      contextFor(hostExec({ firewalld: FIREWALLD_FILTERING })),
    );

    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(FIREWALLD_ZONE_COMMAND);
  });

  it("finds the manager that filters when an installed one is switched off", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          ufw: succeeded(UFW_INACTIVE),
          firewalld: FIREWALLD_FILTERING,
        }),
      ),
    );

    expect(result.status).toBe("pass");
  });

  it("reports fail when every installed manager is switched off", async () => {
    const result = await linuxFirewall.run(contextFor(hostExec({ ufw: succeeded(UFW_INACTIVE) })));

    expect(result.status).toBe("fail");
    expect(result.evidence.command).toBe("/usr/sbin/ufw status");
  });

  it("passes on a running manager when an earlier one could not answer", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          ufw: denied(UFW_NOT_ROOT),
          firewalld: FIREWALLD_FILTERING,
        }),
      ),
    );

    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(FIREWALLD_ZONE_COMMAND);
  });

  it("reports unknown when every installed manager is unreadable", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          ufw: denied(UFW_NOT_ROOT),
          config: denied("cat: /etc/ufw/ufw.conf: Permission denied\n"),
          firewalld: { state: denied("Authorization failed.\n") },
          nft: denied("Error: Could not process rule: Operation not permitted\n"),
        }),
      ),
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown, not fail, when an unreadable manager sits beside an inactive one", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          ufw: succeeded(UFW_INACTIVE),
          firewalld: { state: denied("Authorization failed.\n") },
        }),
      ),
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown when no firewall tool is installed", async () => {
    const result = await linuxFirewall.run(contextFor(hostExec({})));

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.command).toBe(FIREWALL_COMMAND);
    expect(result.evidence.stderr).toContain("No firewall tool is installed");
  });

  it("gives every attempt its own time budget", async () => {
    const timeouts: number[] = [];

    await linuxFirewall.run(
      contextFor(async (command, args, options) => {
        timeouts.push(options.timeoutMs);

        return notFound();
      }),
    );

    expect(timeouts).toEqual(FIREWALL_READS.map(() => FIREWALL_TIMEOUT_MS));
  });

  it("passes a running firewalld whose zones filter", async () => {
    const result = await linuxFirewall.run(
      contextFor(hostExec({ firewalld: FIREWALLD_FILTERING })),
    );

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.evidence.stdout).toBe(
      "running\ndefault zone: public\nzone public target: DEFAULT",
    );
  });

  it("fails a running firewalld whose active zone accepts everything", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          firewalld: {
            ...FIREWALLD_FILTERING,
            active: succeeded("public\n  interfaces: enp0s3\ntrusted\n  interfaces: docker0\n"),
            trusted: succeeded("ACCEPT\n"),
          },
        }),
      ),
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
    expect(result.evidence.stdout).toContain("zone trusted target: ACCEPT");
  });

  it("fails a running firewalld whose default zone accepts everything", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          firewalld: {
            state: succeeded("running\n"),
            default: succeeded("trusted\n"),
            active: succeeded(""),
            trusted: succeeded("ACCEPT\n"),
          },
        }),
      ),
    );

    expect(result.status).toBe("fail");
    expect(result.evidence.stdout).toContain("zone trusted target: ACCEPT");
  });

  it("passes on a zone whose target drops or rejects", async () => {
    for (const target of ["DROP\n", "%%REJECT%%\n"]) {
      // oxlint-disable-next-line no-await-in-loop -- one target after another.
      const result = await linuxFirewall.run(
        contextFor(
          hostExec({
            firewalld: {
              state: succeeded("running\n"),
              default: succeeded("public\n"),
              active: succeeded(""),
              public: succeeded(target),
            },
          }),
        ),
      );

      expect(result.status).toBe("pass");
    }
  });

  it("stays unknown when a zone target cannot be read", async () => {
    const result = await linuxFirewall.run(
      contextFor(
        hostExec({
          firewalld: {
            ...FIREWALLD_FILTERING,
            public: denied("Authorization failed.\n"),
          },
        }),
      ),
    );

    expect(result.status).toBe("unknown");
  });

  it("stays unknown when the active zones cannot be read, without falling through to nft", async () => {
    const calls: string[] = [];

    const exec = hostExec({
      firewalld: {
        state: succeeded("running\n"),
        default: succeeded("public\n"),
        active: denied("Authorization failed.\n"),
        public: succeeded("default\n"),
      },
      nft: succeeded(NFT_RULESET),
    });

    const result = await linuxFirewall.run(
      contextFor(async (command, args, options) => {
        calls.push(command);

        return exec(command, args, options);
      }),
    );

    expect(result.status).toBe("unknown");
    expect(calls).not.toContain("/usr/sbin/nft");
  });
});

describe("linuxFirewall copy", () => {
  it("has no fix button and names the tools it tried", () => {
    expect(linuxFirewall.fix).toBeUndefined();
    expect(linuxFirewall.command).toBe("ufw status; firewall-cmd --state; nft list ruleset");
  });

  it("shows On, Off and Unknown in the window's column", () => {
    expect(columnValue("ufw", UFW_ACTIVE)).toBe("On");
    expect(columnValue("ufw", UFW_INACTIVE)).toBe("Off");
    expect(columnValue("ufw", "")).toBe("Unknown");
  });
});

/** The window's right-hand column for one reading. */
function columnValue(tool: "ufw" | "firewall-cmd" | "nft", stdout: string, code = 0) {
  return linuxFirewall.value(
    parseFirewall(tool, "/usr/sbin/ufw status", succeeded(stdout, code), OBSERVED_AT),
  );
}
