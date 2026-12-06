import type { DeviceCheckClaim } from "@comp/core/api";
import { Schema } from "effect";
import {
  type ClaimVerdict,
  decodeJson,
  type Measurement,
  Seconds,
  verifyMeasured,
} from "./verdict-claims.ts";

/** The evidence readers of Linux checks (spec 9.6): lsblk, ufw, firewalld, nft and systemd. */

// ─── Linux ───────────────────────────────────────────────────────────────────────────────────

interface BlockDevice {
  readonly type?: string | undefined;
  readonly mountpoint?: string | null | undefined;
  readonly children?: readonly BlockDevice[] | undefined;
}

const BlockDevice: Schema.Codec<BlockDevice> = Schema.Struct({
  type: Schema.optional(Schema.String),
  mountpoint: Schema.optional(Schema.NullOr(Schema.String)),
  children: Schema.optional(
    Schema.Array(Schema.suspend((): Schema.Codec<BlockDevice> => BlockDevice)),
  ),
});

const Lsblk = Schema.Struct({ blockdevices: Schema.Array(BlockDevice) });

/** Records, for each node that mounts `/`, whether it or an ancestor is a crypt device. */
function walkBlockDevices(nodes: readonly BlockDevice[], underCrypt: boolean, roots: boolean[]) {
  for (const node of nodes) {
    const encrypted = underCrypt || node.type === "crypt";

    if (node.mountpoint === "/") roots.push(encrypted);

    if (node.children !== undefined) walkBlockDevices(node.children, encrypted, roots);
  }
}

/** Disk encryption from `lsblk`: the device that mounts `/` has a crypt ancestor. */
export function readLinuxDiskEncryption(stdout: string): Measurement {
  const data = decodeJson(stdout, Lsblk);

  if (data === null) return null;

  const roots: boolean[] = [];

  walkBlockDevices(data.blockdevices, false, roots);

  if (roots.length === 0) return null;

  return roots.some(Boolean) ? "pass" : "fail";
}

const NFT_TABLE = /^table\s+(\S+)\s+(\S+)\s*\{$/;
const NFT_CHAIN = /^chain\s+(\S+)\s*\{$/;
const NFT_JUMP = /\b(?:jump|goto)\s+(\S+)/;

/** A quoted string inside a rule, such as a comment: its words never decide what a rule does. */
const NFT_QUOTED = /"(?:[^"\\]|\\.)*"/g;

/** A chain's hook and default policy, as `nft list ruleset` prints them. */
const NFT_HOOK_POLICY = /^type\s+\S+\s+hook\s+\S+\b.*\bpolicy\s+(accept|drop|reject)\b/;

/** A rule that drops or rejects traffic, as a standalone verdict token. */
const NFT_DROP_RULE = /(?:^|[^\w@])(?:drop|reject)\b/;

/** A queue to userspace, which decides a packet only when it cannot be bypassed. */
const NFT_QUEUE_RULE = /(?:^|[^\w@])queue\b/;

const NFT_QUEUE_BYPASS = /\bqueue\b[^\n]*\bbypass\b/;

/** A jump, goto or named object, whose name is a label rather than a verdict. */
const NFT_NAMED = /\b(?:jump|goto|name)\s+\S+/g;

function withoutNames(line: string) {
  return line.replace(NFT_NAMED, (statement) => statement.split(/\s+/, 1)[0] ?? statement);
}

function nftBlocks(rule: string) {
  const named = withoutNames(rule);

  if (NFT_DROP_RULE.test(named)) return true;

  return NFT_QUEUE_RULE.test(named) && !NFT_QUEUE_BYPASS.test(named);
}

interface NftChain {
  readonly key: string;
  hooked: boolean;
  blocks: boolean;
  readonly jumps: string[];
}

/** Splits an nft ruleset into its chains, keyed by table and name. */
function nftChains(lines: readonly string[]) {
  const chains: NftChain[] = [];
  let table = "";
  let current: NftChain | null = null;

  for (const line of lines) {
    if (line.startsWith("#")) continue;

    const tableHeader = NFT_TABLE.exec(line);

    if (tableHeader !== null) {
      table = `${tableHeader[1]}/${tableHeader[2]}`;
      current = null;
      continue;
    }

    const header = NFT_CHAIN.exec(line);

    if (header !== null) {
      current = { key: `${table}/${header[1] ?? ""}`, hooked: false, blocks: false, jumps: [] };
      chains.push(current);
      continue;
    }

    if (line === "}") {
      current = null;
      continue;
    }

    if (current === null) continue;

    const code = line.replace(NFT_QUOTED, '""');
    const hook = NFT_HOOK_POLICY.exec(code);

    if (hook !== null) {
      current.hooked = true;

      if (hook[1] !== "accept") current.blocks = true;
      continue;
    }

    const jump = NFT_JUMP.exec(code);

    if (jump !== null) {
      if (jump[1] !== undefined) current.jumps.push(`${table}/${jump[1]}`);
      continue;
    }

    if (nftBlocks(code)) current.blocks = true;
  }

  return chains;
}

/**
 * Whether an nft ruleset filters traffic: a chain packets can reach (hooked, or jumped to from
 * a reachable chain) with a blocking default policy or rule.
 */
function nftRulesetFilters(lines: readonly string[]) {
  const chains = nftChains(lines);
  const reachable = new Set(chains.filter((chain) => chain.hooked).map((chain) => chain.key));
  let grew = true;

  while (grew) {
    grew = false;

    for (const chain of chains) {
      if (!reachable.has(chain.key)) continue;

      for (const target of chain.jumps) {
        if (!reachable.has(target)) {
          reachable.add(target);
          grew = true;
        }
      }
    }
  }

  return chains.some((chain) => reachable.has(chain.key) && chain.blocks);
}

const UFW_CONFIG = /ufw\.conf/i;
const UFW_ENABLED = /^ENABLED\s*=\s*(yes|no)\s*$/im;

/** A firewalld zone that accepts every packet its rules do not match. */
const FIREWALLD_ACCEPTING_ZONE = /^zone\s+\S+\s+target:\s*ACCEPT\s*$/im;

/** The Linux firewall, from whichever tool answered: ufw, firewalld or nft. */
function readLinuxFirewall(stdout: string, command: string): Measurement {
  if (UFW_CONFIG.test(command)) {
    const enabled = UFW_ENABLED.exec(stdout)?.[1]?.toLowerCase();

    if (enabled === "yes") return "pass";

    if (enabled === "no") return "fail";

    return null;
  }

  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

  if (lines.some((line) => /^Status:\s*active$/i.test(line))) return "pass";

  if (lines.some((line) => /^Status:\s*inactive$/i.test(line))) return "fail";

  if (lines.some((line) => /^running$/i.test(line))) {
    return FIREWALLD_ACCEPTING_ZONE.test(stdout) && /firewall-cmd/i.test(command) ? "fail" : "pass";
  }

  if (lines.some((line) => /^not running$/i.test(line))) return "fail";

  if (!/nft/i.test(command)) return null;

  return nftRulesetFilters(lines) ? "pass" : "fail";
}

/** firewall-cmd answers 252 for `not running`; nft only ever uses its success code. */
export function verifyLinuxFirewall(claim: DeviceCheckClaim): ClaimVerdict {
  return verifyMeasured(claim, {
    read: readLinuxFirewall,
    failExitCodes: /nft/i.test(claim.evidence.command) ? [0] : [0, 252],
  });
}

const LinuxScreenLock = Schema.Struct({
  desktop: Schema.NullOr(Schema.String),
  lockEnabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
  idleDelaySeconds: Seconds,
  lockDelaySeconds: Seconds,
});

/**
 * The GNOME screen lock: lock on, idle delay of 300 seconds or less and a lock delay of 60
 * seconds or less. Any other desktop is unreadable here.
 */
export function readLinuxScreenLock(stdout: string): Measurement {
  const data = decodeJson(stdout, LinuxScreenLock);

  if (data === null || data.desktop?.toLowerCase() !== "gnome") return null;

  const idleDelay = data.idleDelaySeconds ?? null;
  const lockDelay = data.lockDelaySeconds ?? null;

  if (data.lockEnabled === false) return "fail";

  if (data.lockEnabled !== true || idleDelay === null || idleDelay <= 0) return null;

  if (idleDelay > 300) return "fail";

  if (lockDelay === null) return null;

  return lockDelay <= 60 ? "pass" : "fail";
}

/** ClamAV's unit state from `systemctl is-active`. */
export function readClamav(stdout: string): Measurement {
  const state = stdout.trim().toLowerCase();

  if (state === "active") return "pass";

  if (state === "inactive" || state === "failed") return "fail";

  return null;
}
