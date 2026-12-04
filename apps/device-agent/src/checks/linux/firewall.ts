import { EVIDENCE_STDOUT_LIMIT } from "../../shared/constants.ts";
import type { CheckReason, CheckResult } from "../../shared/types.ts";
import {
  boundedStdout,
  checkResult,
  unansweredReason,
  toEvidence,
  toSummaryEvidence,
  toUnmeasuredEvidence,
} from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/** The commands this check tries, in order; the evidence names the one that answered. */
export const FIREWALL_COMMAND = "ufw status; firewall-cmd --state; nft list ruleset";

/** Each tool answers from the running system; a run this long is stuck, not slow. */
export const FIREWALL_TIMEOUT_MS = 10_000;

type FirewallTool = "ufw" | "firewall-cmd" | "nft";

/** The firewalld client, as the fixed binary the check runs. */
const FIREWALLD_PATH = "/usr/bin/firewall-cmd";

/**
 * The world-readable UFW configuration.
 *
 * `ufw status` asks the kernel and needs root; the ufw service reads this file to decide whether
 * to apply the rules, so a signed-in user can read the same state there.
 */
export const UFW_CONFIG_PATH = "/usr/bin/cat";

export const UFW_CONFIG_FILE = "/etc/ufw/ufw.conf";

/** The command the ufw configuration evidence records. */
export const UFW_CONFIG_COMMAND = "cat /etc/ufw/ufw.conf";

/** `ENABLED=yes` or `ENABLED=no`, the line the ufw service and this check both read. */
const UFW_ENABLED_LINE = /^\s*ENABLED\s*=\s*(yes|no)\s*$/im;

/**
 * The firewalld reads behind its `running` answer.
 *
 * `running` says the daemon is up, not what it does with unsolicited inbound traffic: a zone
 * whose target is `ACCEPT` lets everything through on the interfaces bound to it.
 */
export const FIREWALLD_ZONE_COMMAND =
  "firewall-cmd --state; --get-default-zone; --get-active-zones; --get-target";

/** A zone name, as `--get-active-zones` prints it on a line of its own. */
const ZONE_NAME = /^[A-Za-z0-9_-]+$/;

/** A zone target; `%%REJECT%%` is one of firewalld's own spellings. */
const ZONE_TARGET = /^[A-Za-z0-9_%]+$/;

/** The target that accepts every packet the zone's rules do not match. */
const ACCEPTING_ZONE_TARGET = "ACCEPT";

interface FirewallRead {
  readonly tool: FirewallTool;
  /** The real argv, as the evidence records it, so an empty output is unambiguous. */
  readonly command: string;
  readonly path: string;
  readonly args: readonly string[];
}

/**
 * The host firewall managers, in the order they are tried.
 *
 * The manager that is installed and on is the one whose state applies, so a missing tool is
 * skipped and the chain continues past a manager that answers "off" or cannot answer: ufw stays
 * installed and inactive on a host that has switched to firewalld.
 */
export const FIREWALL_READS: readonly FirewallRead[] = [
  {
    tool: "ufw",
    command: "/usr/sbin/ufw status",
    path: "/usr/sbin/ufw",
    args: ["status"],
  },
  {
    tool: "firewall-cmd",
    command: "/usr/bin/firewall-cmd --state",
    path: FIREWALLD_PATH,
    args: ["--state"],
  },
  {
    tool: "nft",
    command: "/usr/sbin/nft list ruleset",
    path: "/usr/sbin/nft",
    args: ["list", "ruleset"],
  },
];

const UFW_ACTIVE = /^Status:\s*active\b/im;

const UFW_INACTIVE = /^Status:\s*inactive\b/im;

const RUNNING = "running";

const NOT_RUNNING = "not running";

/** A table, with the family and name that scope the chain names inside it. */
const NFT_TABLE_LINE = /^table\s+(\S+)\s+(\S+)\s*\{\s*$/;

/** A chain, which a jump names and only a hook can reach from the kernel. */
const NFT_CHAIN_LINE = /^chain\s+(\S+)\s*\{\s*$/;

/**
 * A hook declaration and its default policy, as in
 * `type filter hook input priority filter; policy drop;`.
 */
const NFT_HOOK_LINE = /^type\s+\S+\s+hook\s+\S+\b.*\bpolicy\s+(accept|drop|reject)\b/;

/** A jump or goto, which is the only way a chain reaches another one. */
const NFT_JUMP = /\b(?:jump|goto)\s+(\S+)/;

/**
 * A verdict that drops or rejects traffic, as a standalone rule token.
 *
 * The word has to start a token of its own: `@drop-candidates` names a set and `queue_num` names a
 * counter, and reading either as a verdict would call an accepting chain filtered. `accept` is
 * not a verdict here: it ends the chain early and leaves the packet to the chain's policy, so a
 * chain that accepts by default still lets everything through. `counter` and `log` only count and
 * write. `dnat`, `snat` and `masquerade` rewrite an address without deciding whether a packet
 * passes.
 */
const NFT_DROP_VERDICT = /(?:^|[^\w@])(?:drop|reject)\b/;

/** A queue to userspace, which decides a packet only when it cannot be bypassed. */
const NFT_QUEUE_VERDICT = /(?:^|[^\w@])queue\b/;

/** `queue bypass` accepts the packet when no userspace listener is running. */
const NFT_QUEUE_BYPASS = /\bqueue\b[^\n]*\bbypass\b/;

/** A double-quoted string in a rule, such as the value of `comment "…"`. */
const NFT_QUOTED = /"(?:[^"\\]|\\.)*"/g;

/**
 * A jump, goto or named object (`counter name drop-packets`), whose name is not a verdict.
 *
 * The word after `name` is only a label, and the word after `jump` is a chain: reading either as
 * a verdict would call a counting rule or a jump filtering.
 */
const NFT_NAMED = /\b(?:jump|goto|name)\s+\S+/g;

/**
 * The rule without its quoted strings.
 *
 * A verdict is a keyword, and a comment can name any word: `counter accept comment "drop handled
 * upstream"` lets the packet through. Reading that comment as a verdict would call an open machine
 * filtered.
 */
function withoutQuoted(line: string): string {
  return line.replace(NFT_QUOTED, '""');
}

/** The rule without the names it jumps to or declares, which are labels rather than verdicts. */
function withoutNames(line: string): string {
  return line.replace(NFT_NAMED, (statement) => statement.split(/\s+/, 1)[0] ?? statement);
}

/**
 * Whether a rule changes a packet's fate.
 *
 * A `drop` or `reject` does. A `queue` hands the packet to userspace, which decides it, unless
 * `bypass` is set: then the kernel accepts it when no listener is running, so the rule filters
 * nothing.
 */
function filtersTraffic(line: string): boolean {
  const rule = withoutNames(withoutQuoted(line));

  if (NFT_DROP_VERDICT.test(rule)) return true;

  return NFT_QUEUE_VERDICT.test(rule) && !NFT_QUEUE_BYPASS.test(rule);
}

/** One chain, as the ruleset declares it. */
interface NftChain {
  /** The family and table that scope the chain, as the evidence summary writes them. */
  readonly scope: string;
  readonly name: string;
  /** A hook reaches this chain from the kernel. A chain only a jump reaches is reached through it. */
  hooked: boolean;
  dropsByDefault: boolean;
  hasFilteringRule: boolean;
  /** Keys of the chains this one jumps or goes to, in the same table. */
  jumps: string[];
  /** The hook declaration, kept verbatim for the evidence summary. */
  hookLine: string | null;
  /** The jump or goto rules, which are what make the chain below reachable. */
  jumpLines: string[];
  /** Every rule that changes a packet's fate, kept verbatim for the summary. */
  verdictLines: string[];
}

/**
 * The chains of a ruleset, keyed by family, table and name.
 *
 * The family and the table belong in the key: `table ip filter` and `table ip6 filter` both hold a
 * chain called `FORWARD` with a different policy, and a jump only ever names a chain in its own
 * table.
 */
function readChains(ruleset: string): Map<string, NftChain> {
  const chains = new Map<string, NftChain>();
  let depth = 0;
  let table = "";
  let scope = "";
  let current: NftChain | null = null;

  for (const raw of ruleset.split("\n")) {
    const line = raw.trim();

    if (line === "" || line.startsWith("#")) continue;

    if (line.endsWith("{")) {
      depth += 1;

      const tableMatch = NFT_TABLE_LINE.exec(line);

      if (tableMatch !== null && depth === 1) {
        table = `${tableMatch[1]}/${tableMatch[2]}`;
        scope = `${tableMatch[1]} ${tableMatch[2]}`;
        continue;
      }

      const chainMatch = NFT_CHAIN_LINE.exec(line);

      if (chainMatch !== null && depth === 2 && chainMatch[1] !== undefined) {
        current = {
          scope,
          name: chainMatch[1],
          hooked: false,
          dropsByDefault: false,
          hasFilteringRule: false,
          jumps: [],
          hookLine: null,
          jumpLines: [],
          verdictLines: [],
        };
        chains.set(`${table}/${chainMatch[1]}`, current);
      }

      continue;
    }

    if (line === "}") {
      if (depth === 2) current = null;

      depth -= 1;

      continue;
    }

    if (current === null) continue;

    const hook = NFT_HOOK_LINE.exec(line);

    if (hook !== null) {
      current.hooked = true;
      current.hookLine = line;

      const policy = hook[1];

      if (policy === "drop" || policy === "reject") {
        current.dropsByDefault = true;
      }

      continue;
    }

    const rule = withoutQuoted(line);

    const jump = NFT_JUMP.exec(rule);
    const filters = filtersTraffic(line);

    if (jump?.[1] !== undefined) {
      current.jumps.push(`${table}/${jump[1]}`);
      current.jumpLines.push(line);
    }

    if (filters) {
      current.hasFilteringRule = true;
      current.verdictLines.push(line);
    }
  }

  return chains;
}

/**
 * Whether an `nft list ruleset` output filters traffic.
 *
 * Only a chain a hook reaches can filter, and inside it only a drop or reject policy, or a rule
 * that drops, rejects or queues. A table, an unhooked chain that nothing jumps to, a `counter` or
 * `log` rule, a NAT rule, and a chain that accepts by default change no packet's fate, so a
 * machine that prints only them is open. Reading that needs the chain boundaries and the jump
 * graph, not the lines alone.
 */
export interface RulesetAssessment {
  readonly filters: boolean;
  /** The chains the verdict rests on, in nft syntax, small enough for the API to store whole. */
  readonly summary: string;
}

/** One reached chain, as the evidence summary writes it. */
interface SummarizedChain {
  /** The family, table and name, which is how a jump names it. */
  readonly key: string;
  readonly scope: string;
  readonly name: string;
  /** The hook and jump lines: without them the server cannot reach this chain. */
  readonly connectors: string[];
  /** The rules that decide a packet's fate. */
  readonly verdicts: string[];
  /** Whether the verdict rests on this chain, so it is written before the chains that feed it. */
  readonly decides: boolean;
  /** Whether a kept deciding chain is reached through this one, so it is never trimmed away. */
  readonly needed: boolean;
}

/** The summary order: the deciding chain, the hook that reaches it, then context. */
function rank(part: SummarizedChain): number {
  if (part.decides) return 0;

  return part.needed ? 1 : 2;
}

/** Renders the chains as one nft document, keeping the first `counts[i]` verdicts of chain i. */
function renderSummary(parts: readonly SummarizedChain[], counts: readonly number[]): string {
  const byScope = new Map<string, string[]>();

  parts.forEach((part, index) => {
    const lines = [...part.connectors, ...part.verdicts.slice(0, counts[index] ?? 0)];

    const bodies = byScope.get(part.scope) ?? [];

    bodies.push(`chain ${part.name} {\n${lines.join("\n")}\n}`);
    byScope.set(part.scope, bodies);
  });

  return [...byScope]
    .map(([scope, bodies]) => `table ${scope} {\n${bodies.join("\n")}\n}`)
    .join("\n");
}

/**
 * For each reached chain, the chain that jumps to it and the line that does.
 *
 * A chain can be reached from several places; the first one found is the path the summary keeps,
 * which is enough for the server to follow the same verdict.
 */
function jumpingParents(
  chains: Map<string, NftChain>,
  reached: ReadonlySet<string>,
): Map<string, { readonly from: string; readonly line: string }> {
  const parents = new Map<string, { from: string; line: string }>();

  const queue = [...reached].filter((key) => chains.get(key)?.hooked === true);

  let index = 0;

  while (index < queue.length) {
    const from = queue[index];
    index += 1;

    if (from === undefined) continue;

    const chain = chains.get(from);

    if (chain === undefined) continue;

    chain.jumps.forEach((target, position) => {
      const line = chain.jumpLines[position];

      if (line === undefined || parents.has(target) || !reached.has(target)) {
        return;
      }

      parents.set(target, { from, line });
      queue.push(target);
    });
  }

  return parents;
}

/** The chains a deciding chain needs: itself and every chain that jumps toward it. */
function ancestorClosure(
  deciding: readonly string[],
  parents: ReadonlyMap<string, { readonly from: string }>,
): ReadonlySet<string> {
  const needed = new Set<string>();

  for (const key of deciding) {
    let current: string | undefined = key;

    while (current !== undefined && !needed.has(current)) {
      needed.add(current);
      current = parents.get(current)?.from;
    }
  }

  return needed;
}

/**
 * The chains a hook reaches, in nft syntax, cut to the size the server stores.
 *
 * The server parses this summary again, so a cut must keep what makes the verdict. Every kept
 * chain keeps its hook line, and a chain on the way to a deciding chain keeps only the jumps and
 * gotos that stay on that path: a hook with more jumps than the budget used to lose the whole
 * hook while the unreachable target stayed, which turned a measured pass into unknown on the
 * server. Every kept deciding chain then gets its decisive line before any chain gets a second
 * rule. Optional chains are dropped first, then whole deciding paths, which a real ruleset does
 * not reach.
 */
function summarizeChains(
  chains: Map<string, NftChain>,
  reached: ReadonlySet<string>,
  limit: number,
): string {
  const deciding: string[] = [];

  for (const [key, chain] of chains) {
    if (reached.has(key) && (chain.dropsByDefault || chain.hasFilteringRule)) {
      deciding.push(key);
    }
  }

  const parents = jumpingParents(chains, reached);

  const needed = ancestorClosure(deciding, parents);

  const byScope = new Map<string, SummarizedChain[]>();

  for (const [key, chain] of chains) {
    if (!reached.has(key)) continue;

    const keepsPath = needed.has(key);

    const connectors = [
      ...(chain.hookLine === null ? [] : [chain.hookLine]),
      ...chain.jumpLines.filter(
        (_line, position) => !keepsPath || needed.has(chain.jumps[position] ?? ""),
      ),
    ];

    const list = byScope.get(chain.scope) ?? [];

    list.push({
      key,
      scope: chain.scope,
      name: chain.name,
      connectors,
      verdicts: chain.verdictLines.filter((line) => !connectors.includes(line)),
      decides: chain.dropsByDefault || chain.hasFilteringRule,
      needed: keepsPath,
    });
    byScope.set(chain.scope, list);
  }

  // Paths come first, so trimming the end removes context, never a witness.
  const parts = [...byScope.values()].flat().toSorted((left, right) => rank(left) - rank(right));

  let kept = parts;

  while (kept.length > 0 && renderSummary(kept, []).length > limit) {
    // An optional chain is context only.
    const optional = kept.findLastIndex((part) => !part.needed);

    if (optional !== -1) {
      kept = kept.filter((_part, index) => index !== optional);
      continue;
    }

    // Even the paths do not fit: drop the last deciding chain with its whole path, so a kept
    // hook is never separated from the chain it reaches.
    const lastDeciding = kept.findLastIndex((part) => part.decides);

    if (lastDeciding === -1) {
      kept = kept.slice(0, -1);
      continue;
    }

    const path = new Set<string>();
    let cursor: string | undefined = kept[lastDeciding]?.key;

    while (cursor !== undefined && !path.has(cursor)) {
      path.add(cursor);
      cursor = parents.get(cursor)?.from;
    }

    kept = kept.filter((part) => !path.has(part.key));
  }

  const counts = kept.map(() => 0);

  /** Adds this chain's next decisive rule when it still fits, and says whether it did. */
  const addVerdict = (part: SummarizedChain, index: number): boolean => {
    const fitted = counts[index] ?? 0;

    if (part.verdicts.length <= fitted) return false;

    counts[index] = fitted + 1;

    if (renderSummary(kept, counts).length <= limit) return true;

    counts[index] = fitted;

    return false;
  };

  // The decisive rule of every kept chain is what the server reads, so each one gets a place
  // before any chain gets a second rule.
  for (const [index, part] of kept.entries()) {
    if (part.decides) addVerdict(part, index);
  }

  for (const [index, part] of kept.entries()) {
    while (addVerdict(part, index)) {
      // Keep filling the budget with this chain's rules.
    }
  }

  return renderSummary(kept, counts);
}

/**
 * The verdict for one ruleset, with the part of it the verdict rests on.
 *
 * The summary is what the evidence records when the whole ruleset does not fit the API's limit:
 * the chains a hook reaches, with the lines that decide the verdict, which is what the server
 * rule reads too.
 */
export function assessRuleset(ruleset: string): RulesetAssessment {
  const chains = readChains(ruleset);
  const queue: string[] = [];

  for (const [key, chain] of chains) {
    if (chain.hooked) queue.push(key);
  }

  const reached = new Set<string>();
  let filters = false;

  while (queue.length > 0) {
    const key = queue.pop();

    if (key === undefined || reached.has(key)) continue;

    reached.add(key);

    const chain = chains.get(key);

    if (chain === undefined) continue;

    if (chain.dropsByDefault || chain.hasFilteringRule) filters = true;

    queue.push(...chain.jumps);
  }

  return {
    filters,
    summary: summarizeChains(chains, reached, EVIDENCE_STDOUT_LIMIT),
  };
}

/**
 * The UFW state from its configuration file, which needs no privileges.
 *
 * A file that is missing, unreadable, or does not name `ENABLED` is `unknown`, never an "off":
 * the file says what ufw applies at boot, and a machine whose configuration cannot be read has
 * not been measured. `ENABLED=no` is a measured off, because the service applies no rules then.
 */
export function parseUfwConfig(outcome: ExecOutcome, observedAt: string): CheckResult {
  const evidence = toEvidence(UFW_CONFIG_COMMAND, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("firewall", "unknown", unanswered, evidence, observedAt);
  }

  if (outcome.exitCode !== 0) {
    return checkResult("firewall", "unknown", "empty_output", evidence, observedAt);
  }

  const enabled = UFW_ENABLED_LINE.exec(outcome.stdout)?.[1]?.toLowerCase();

  if (enabled === "yes") {
    return checkResult("firewall", "pass", "enabled", evidence, observedAt);
  }

  if (enabled === "no") {
    return checkResult("firewall", "fail", "disabled", evidence, observedAt);
  }

  return checkResult("firewall", "unknown", "unrecognized_output", evidence, observedAt);
}

/**
 * Turns one command outcome from the tool that answered into the tri-state result.
 *
 * ufw and firewall-cmd answer their own "off" state with a non-zero exit, so those outputs are
 * read even when the exit code is not 0. nft has no such answer: a fail needs an exit code of 0
 * that returned no rules, because an nft that could not read the ruleset must stay `unknown`.
 */
export function parseFirewall(
  tool: FirewallTool,
  command: string,
  outcome: ExecOutcome,
  observedAt: string,
): CheckResult {
  const evidence = toEvidence(command, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("firewall", "unknown", unanswered, evidence, observedAt);
  }

  const output = outcome.stdout.trim();

  if (tool === "nft") {
    if (outcome.exitCode !== 0) {
      return checkResult("firewall", "unknown", "command_failed", evidence, observedAt);
    }

    const assessment = assessRuleset(output);

    // A long ruleset would be cut in half by the API, and half a ruleset reads as nothing, so a
    // ruleset that does not fit records the chains the verdict rests on instead.
    const nftEvidence = {
      ...evidence,
      stdout: boundedStdout(outcome.stdout, () => assessment.summary),
    };

    return checkResult(
      "firewall",
      assessment.filters ? "pass" : "fail",
      assessment.filters ? "enabled" : "disabled",
      nftEvidence,
      observedAt,
    );
  }

  if (output === "") {
    return checkResult("firewall", "unknown", "empty_output", evidence, observedAt);
  }

  if (tool === "ufw") {
    if (UFW_ACTIVE.test(output)) {
      return checkResult("firewall", "pass", "enabled", evidence, observedAt);
    }

    if (UFW_INACTIVE.test(output)) {
      return checkResult("firewall", "fail", "disabled", evidence, observedAt);
    }
  }

  if (tool === "firewall-cmd") {
    if (output === RUNNING) {
      return checkResult("firewall", "pass", "enabled", evidence, observedAt);
    }

    if (output === NOT_RUNNING) {
      return checkResult("firewall", "fail", "disabled", evidence, observedAt);
    }
  }

  return checkResult("firewall", "unknown", "unrecognized_output", evidence, observedAt);
}

const COULD_NOT_READ =
  "We could not read the firewall state. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "The firewall is active.",
  disabled: "The firewall is off.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading the firewall state took too long.",
};

/** Whether one zone query answered, rather than being refused or cut short. */
function zoneAnswered(outcome: ExecOutcome): boolean {
  return unansweredReason(outcome) === null && outcome.exitCode === 0;
}

/** The zone names in a `--get-active-zones` answer; an indented binding line is not a zone. */
function zoneNames(stdout: string): readonly string[] {
  const names = new Set<string>();

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();

    if (ZONE_NAME.test(line)) names.add(line);
  }

  return [...names];
}

/** The one zone a query names, or null when the answer is not a single zone name. */
function zoneName(stdout: string): string | null {
  const line = stdout.trim();

  return ZONE_NAME.test(line) ? line : null;
}

/** The target a `--get-target` answer names, or null when the answer is not one. */
function zoneTarget(stdout: string): string | null {
  const line = stdout.trim();

  return ZONE_TARGET.test(line) ? line : null;
}

/** The unknown result for zone data the check could not finish reading. */
function zoneUnknown(outcomes: readonly ExecOutcome[], observedAt: string): CheckResult {
  const reason =
    outcomes.map((outcome) => unansweredReason(outcome)).find((value) => value !== null) ??
    "unrecognized_output";

  return checkResult(
    "firewall",
    "unknown",
    reason,
    toSummaryEvidence(FIREWALLD_ZONE_COMMAND, outcomes, `${RUNNING}\nzone state could not be read`),
    observedAt,
  );
}

/**
 * Whether a running firewalld filters, from the zones it applies to this machine.
 *
 * Every zone that can decide an inbound packet is read: the default zone, which takes the
 * interfaces no zone claims, and every active zone. A zone whose target is `ACCEPT` accepts what
 * its rules do not match, which is an open firewall for the interfaces bound to it. Zone data that
 * cannot be read is `unknown`, never a pass and never a fail.
 */
async function readFirewalldZones(
  context: CheckContext,
  state: ExecOutcome,
  observedAt: string,
): Promise<CheckResult> {
  const query = (args: readonly string[]) =>
    context.exec(FIREWALLD_PATH, args, {
      timeoutMs: FIREWALL_TIMEOUT_MS,
      signal: context.signal,
    });

  const [defaultOutcome, activeOutcome] = await Promise.all([
    query(["--get-default-zone"]),
    query(["--get-active-zones"]),
  ]);

  const outcomes: ExecOutcome[] = [state, defaultOutcome, activeOutcome];

  const defaultZone = zoneAnswered(defaultOutcome) ? zoneName(defaultOutcome.stdout) : null;

  const activeZones = zoneAnswered(activeOutcome) ? zoneNames(activeOutcome.stdout) : null;

  if (defaultZone === null || activeZones === null) {
    return zoneUnknown(outcomes, observedAt);
  }

  const zones = [...new Set([defaultZone, ...activeZones])];

  const targetOutcomes = await Promise.all(
    zones.map((zone) => query([`--zone=${zone}`, "--get-target"])),
  );

  const targets: Array<{ readonly zone: string; readonly target: string }> = [];

  for (const [index, zone] of zones.entries()) {
    const outcome = targetOutcomes[index];

    const target =
      outcome !== undefined && zoneAnswered(outcome) ? zoneTarget(outcome.stdout) : null;

    if (target === null) {
      return zoneUnknown([...outcomes, ...targetOutcomes], observedAt);
    }

    targets.push({ zone, target });
  }

  // `running` is kept first: it is what the server rule reads for a pass, and a target of ACCEPT
  // below it is what turns a measured open firewall into a fail.
  const summary = [
    RUNNING,
    `default zone: ${defaultZone}`,
    ...targets.map(({ zone, target }) => `zone ${zone} target: ${target.toUpperCase()}`),
  ].join("\n");

  const evidence = toSummaryEvidence(
    FIREWALLD_ZONE_COMMAND,
    [...outcomes, ...targetOutcomes],
    summary,
  );

  const open = targets.some(({ target }) => target.toUpperCase() === ACCEPTING_ZONE_TARGET);

  return checkResult(
    "firewall",
    open ? "fail" : "pass",
    open ? "disabled" : "enabled",
    evidence,
    observedAt,
  );
}

/** The host firewall: ufw, firewalld or nftables, whichever manages this machine. */
export const linuxFirewall: CheckDefinition = {
  type: "firewall",
  platforms: ["linux"],
  label: "Firewall",
  command: FIREWALL_COMMAND,
  timeoutMs: FIREWALL_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    /** An installed manager that answered, but not "on". */
    let inactive: CheckResult | null = null;

    /** An installed manager that could not answer; it could be the one that filters this host. */
    let unreadable: CheckResult | null = null;

    for (const read of FIREWALL_READS) {
      // oxlint-disable-next-line no-await-in-loop -- one manager after another, in order.
      const outcome = await context.exec(read.path, read.args, {
        timeoutMs: FIREWALL_TIMEOUT_MS,
        signal: context.signal,
      });

      // Not installed is not an answer; the next manager is the one this machine uses.
      if (outcome.error === "not_found") continue;

      let result = parseFirewall(read.tool, read.command, outcome, observedAt);

      // `ufw status` asks the kernel and needs root; the world-readable configuration says
      // whether ufw applies its rules, and that is a measurement the signed-in user can take.
      if (read.tool === "ufw" && result.status === "unknown") {
        const config = parseUfwConfig(
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await context.exec(UFW_CONFIG_PATH, [UFW_CONFIG_FILE], {
            timeoutMs: FIREWALL_TIMEOUT_MS,
            signal: context.signal,
          }),
          observedAt,
        );

        // An unreadable configuration is not a better answer than the unreadable status.
        if (config.status !== "unknown") result = config;
      }

      // A running firewalld is this machine's policy, so its zones settle the check: a zone that
      // accepts unmatched inbound traffic is a measured open firewall, and zone data the agent
      // cannot read stays unknown rather than being read as a pass.
      if (read.tool === "firewall-cmd" && result.status === "pass") {
        return readFirewalldZones(context, outcome, observedAt);
      }

      // The first manager that reports its firewall on settles the check: an inactive ufw cannot
      // hide a running firewalld, and a running firewalld is what this machine enforces.
      if (result.status === "pass") return result;

      // Neither "off" nor "could not read" is the last word: another manager may be the one that
      // filters this host, and an inactive manager that stays installed says nothing about it.
      if (result.status === "fail") inactive ??= result;
      else unreadable ??= result;
    }

    // A manager we could not read could be the active one, so it outranks an inactive answer.
    if (unreadable !== null) return unreadable;

    // Every installed manager answered, and every one of them is off.
    if (inactive !== null) return inactive;

    return checkResult(
      "firewall",
      "unknown",
      "command_failed",
      toUnmeasuredEvidence(
        FIREWALL_COMMAND,
        "",
        "No firewall tool is installed: ufw, firewall-cmd and nft are all missing.",
      ),
      observedAt,
    );
  },

  describe(checkResultValue: CheckResult): string {
    if (checkResultValue.reason !== undefined) {
      return SENTENCES[checkResultValue.reason];
    }

    if (checkResultValue.status === "pass") return SENTENCES.enabled;

    if (checkResultValue.status === "fail") return SENTENCES.disabled;

    return COULD_NOT_READ;
  },

  value(checkResultValue: CheckResult): string {
    if (checkResultValue.status === "pass") return "On";

    if (checkResultValue.status === "fail") return "Off";

    return "Unknown";
  },
};
