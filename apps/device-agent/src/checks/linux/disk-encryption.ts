import { Schema } from "effect";
import { EVIDENCE_STDOUT_LIMIT } from "../../shared/constants.ts";
import type { CheckReason, CheckResult } from "../../shared/types.ts";
import { checkResult, clamp, unansweredReason, parseJson, toEvidence } from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/**
 * The command this check runs, as the evidence records it.
 *
 * `MOUNTPOINTS` lists every mount of a device; the singular `MOUNTPOINT` column shows only one of
 * them, usually the most recent, so a later bind mount can hide the `/` the rule needs.
 */
export const LSBLK_COMMAND = "lsblk -J -o NAME,TYPE,MOUNTPOINT,MOUNTPOINTS";

export const LSBLK_PATH = "/usr/bin/lsblk";

export const LSBLK_ARGS: readonly string[] = ["-J", "-o", "NAME,TYPE,MOUNTPOINT,MOUNTPOINTS"];

/**
 * The read for a util-linux before 2.37, which has no `MOUNTPOINTS` column.
 *
 * Asking such an `lsblk` for the column exits non-zero without a tree, so the check retries with
 * the older columns instead of reporting unknown on a machine whose root it can still see.
 */
export const LEGACY_LSBLK_COMMAND = "lsblk -J -o NAME,TYPE,MOUNTPOINT";

export const LEGACY_LSBLK_ARGS: readonly string[] = ["-J", "-o", "NAME,TYPE,MOUNTPOINT"];

/** `lsblk` refusing a column this util-linux does not know. */
const UNKNOWN_COLUMN = /unknown column|invalid column|not supported/i;

/** `lsblk` answers from sysfs; a run this long is stuck, not slow. */
export const LSBLK_TIMEOUT_MS = 10_000;

/** A block device as `lsblk -J` nests it. */
interface LsblkNode {
  readonly name: string;
  readonly type: string;
  readonly mountpoint?: string | null | undefined;
  /** Every mount of the device, when this util-linux prints the column. */
  readonly mountpoints?: readonly (string | null)[] | null | undefined;
  readonly children?: readonly LsblkNode[] | undefined;
}

const LsblkNodeSchema: Schema.Codec<LsblkNode> = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  mountpoint: Schema.optional(Schema.NullOr(Schema.String)),
  mountpoints: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(Schema.String)))),
  children: Schema.optional(
    Schema.Array(Schema.suspend((): Schema.Codec<LsblkNode> => LsblkNodeSchema)),
  ),
});

/** Whether this device mounts `/`, across every mount it has rather than the one printed first. */
function mountsRoot(node: LsblkNode): boolean {
  const mountpoints = node.mountpoints;

  if (mountpoints !== undefined && mountpoints !== null && mountpoints.length > 0) {
    return mountpoints.includes("/");
  }

  return node.mountpoint === "/";
}

/** Whether the singular column the server reads prints a node that mounts `/`. */
function printsRoot(nodes: readonly LsblkNode[]): boolean {
  return nodes.some((node) => node.mountpoint === "/" || printsRoot(node.children ?? []));
}

const LsblkTreeSchema = Schema.Struct({
  blockdevices: Schema.Array(LsblkNodeSchema),
});

/**
 * The nodes from a top-level device down to the one that mounts `/`, or null.
 *
 * The root node records `mountpoint: "/"`, which is the one value the server rule reads. The
 * singular column can name a different mount of the same device when a later bind mount is the
 * one `lsblk` prints, and the evidence must still show the root this check measured.
 */
function trimToRoot(nodes: readonly LsblkNode[]): LsblkNode | null {
  for (const node of nodes) {
    if (mountsRoot(node)) {
      return { name: node.name, type: node.type, mountpoint: "/" };
    }

    const child = trimToRoot(node.children ?? []);

    if (child !== null) {
      return {
        name: node.name,
        type: node.type,
        mountpoint: node.mountpoint ?? null,
        children: [child],
      };
    }
  }

  return null;
}

/**
 * The one branch of the tree the rule reads, as evidence a long `lsblk` run can carry instead of
 * a document the API would cut in half.
 */
function summarizeTree(nodes: readonly LsblkNode[]): string {
  const root = trimToRoot(nodes);

  return JSON.stringify({ blockdevices: root === null ? [] : [root] });
}

/**
 * Whether the file system mounted at `/` sits on a `crypt` device.
 *
 * Returns null when no node mounts `/` at all, which is a tree this check cannot read a root
 * from: a container, or a file system `lsblk` does not list. `underCrypt` carries the ancestors,
 * and the node that mounts `/` counts too: a file system mounted straight from a LUKS mapping
 * prints `type: crypt` and `mountpoint: /` on one node, and usually it is the LVM volume inside
 * the LUKS device.
 */
function encryptedRoot(nodes: readonly LsblkNode[], underCrypt: boolean): boolean | null {
  for (const node of nodes) {
    if (mountsRoot(node)) return underCrypt || node.type === "crypt";

    const child = encryptedRoot(node.children ?? [], underCrypt || node.type === "crypt");

    if (child !== null) return child;
  }

  return null;
}

/**
 * The stdout to record for a tree.
 *
 * The server rule reads the singular `mountpoint` column. When a later bind mount made `lsblk`
 * print that column somewhere other than `/`, the raw document no longer shows the root this
 * check measured, so the branch the rule reads is recorded instead. A tree too long to store is
 * cut to the same branch, which keeps the evidence valid rather than a document cut in half.
 */
function recordedStdout(raw: string, nodes: readonly LsblkNode[]): string {
  if (raw.length <= EVIDENCE_STDOUT_LIMIT && printsRoot(nodes)) return raw;

  return clamp(summarizeTree(nodes), EVIDENCE_STDOUT_LIMIT);
}

/**
 * Turns one command outcome into the tri-state result.
 *
 * A readable tree whose root has no `crypt` ancestor is a measured `fail`. A tree that is not
 * JSON, or one with no node mounting `/`, is `unknown`: the check only speaks about a root it
 * could find.
 */
export function parseLsblk(
  outcome: ExecOutcome,
  observedAt: string,
  command: string = LSBLK_COMMAND,
): CheckResult {
  const evidence = toEvidence(command, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("disk_encryption", "unknown", unanswered, evidence, observedAt);
  }

  if (outcome.stdout.trim() === "") {
    return checkResult("disk_encryption", "unknown", "empty_output", evidence, observedAt);
  }

  const tree = parseJson(LsblkTreeSchema, outcome.stdout);

  if (tree === null) {
    return checkResult("disk_encryption", "unknown", "unrecognized_output", evidence, observedAt);
  }

  const treeEvidence = {
    ...evidence,
    stdout: recordedStdout(outcome.stdout, tree.blockdevices),
  };

  const encrypted = encryptedRoot(tree.blockdevices, false);

  if (encrypted === null) {
    return checkResult(
      "disk_encryption",
      "unknown",
      "unrecognized_output",
      treeEvidence,
      observedAt,
    );
  }

  return checkResult(
    "disk_encryption",
    encrypted ? "pass" : "fail",
    encrypted ? "enabled" : "disabled",
    treeEvidence,
    observedAt,
  );
}

const COULD_NOT_READ =
  "We could not read the disk layout. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "The disk that holds the system is encrypted.",
  disabled: "The disk that holds the system is not encrypted.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading the disk layout took too long.",
};

/** LUKS disk encryption behind the file system mounted at `/`. */
export const linuxDiskEncryption: CheckDefinition = {
  type: "disk_encryption",
  platforms: ["linux"],
  label: "Disk encryption",
  command: LSBLK_COMMAND,
  timeoutMs: LSBLK_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(LSBLK_PATH, LSBLK_ARGS, {
      timeoutMs: LSBLK_TIMEOUT_MS,
      signal: context.signal,
    });

    // Only a column this util-linux does not know earns the older read; an lsblk that is missing
    // or refused must stay the answer, because the legacy columns would not change it.
    if (outcome.error !== "failed" || !UNKNOWN_COLUMN.test(outcome.stderr)) {
      return parseLsblk(outcome, observedAt);
    }

    const legacy = await context.exec(LSBLK_PATH, LEGACY_LSBLK_ARGS, {
      timeoutMs: LSBLK_TIMEOUT_MS,
      signal: context.signal,
    });

    return parseLsblk(legacy, observedAt, LEGACY_LSBLK_COMMAND);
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
