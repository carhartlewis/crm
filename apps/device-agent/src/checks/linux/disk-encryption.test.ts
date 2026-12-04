import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  LEGACY_LSBLK_ARGS,
  LEGACY_LSBLK_COMMAND,
  LSBLK_ARGS,
  LSBLK_COMMAND,
  LSBLK_PATH,
  LSBLK_TIMEOUT_MS,
  linuxDiskEncryption,
  parseLsblk,
} from "./disk-encryption.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/** `lsblk -J -o NAME,TYPE,MOUNTPOINT` on Ubuntu with LUKS under LVM. */
const ENCRYPTED = `{
   "blockdevices": [
      {"name":"nvme0n1", "type":"disk", "mountpoint":null,
         "children": [
            {"name":"nvme0n1p2", "type":"part", "mountpoint":"/boot",
               "children": [
                  {"name":"nvme0n1p3", "type":"part", "mountpoint":null,
                     "children": [
                        {"name":"nvme0n1p3_crypt", "type":"crypt", "mountpoint":null,
                           "children": [
                              {"name":"ubuntu--vg-ubuntu--lv", "type":"lvm", "mountpoint":"/"}
                           ]
                        }
                     ]
                  }
               ]
            }
         ]
      }
   ]
}`;

/** The same machine with the root file system on a plain partition. */
const PLAIN_ROOT = `{
   "blockdevices": [
      {"name":"sda", "type":"disk", "mountpoint":null,
         "children": [
            {"name":"sda1", "type":"part", "mountpoint":"/boot"},
            {"name":"sda2", "type":"part", "mountpoint":"/"}
         ]
      }
   ]
}`;

/** Captured on a Linux container: `lsblk` prints one object per line group, joined by `},{`. */
const CAPTURED_PLAIN_ROOT = `{
   "blockdevices": [
      {
         "name": "vda",
         "type": "disk",
         "mountpoint": "/usr/local/share/ca-certificates/vercel-proxy-ca.crt"
      },{
         "name": "vdb",
         "type": "disk",
         "mountpoint": "/"
      }
   ]
}`;

/** A container: no block device carries the root file system. */
const NO_ROOT = `{
   "blockdevices": [
      {"name":"loop0", "type":"loop", "mountpoint":"/snap/core20/1974"}
   ]
}`;

/**
 * The same plain machine after a later bind mount: `lsblk` prints the bind target in the singular
 * column, and only the plural column still names `/`.
 */
const BIND_MOUNTED_PLAIN_ROOT = `{
   "blockdevices": [
      {"name":"sda", "type":"disk", "mountpoint":null,
         "children": [
            {"name":"sda2", "type":"part", "mountpoint":"/srv/chroot",
               "mountpoints":["/srv/chroot","/"]}
         ]
      }
   ]
}`;

/** The encrypted machine with a bind mount that hid the root from the singular column. */
const BIND_MOUNTED_ENCRYPTED_ROOT = `{
   "blockdevices": [
      {"name":"nvme0n1", "type":"disk", "mountpoint":null,
         "children": [
            {"name":"nvme0n1p3", "type":"part", "mountpoint":null,
               "children": [
                  {"name":"nvme0n1p3_crypt", "type":"crypt", "mountpoint":null,
                     "children": [
                        {"name":"ubuntu--vg-ubuntu--lv", "type":"lvm", "mountpoint":"/var/lib/docker",
                           "mountpoints":["/var/lib/docker","/"]}
                     ]
                  }
               ]
            }
         ]
      }
   ]
}`;

function succeeded(stdout: string, stderr = ""): ExecOutcome {
  return { stdout, stderr, exitCode: 0, durationMs: 46 };
}

function failed(
  stderr: string,
  error: NonNullable<ExecOutcome["error"]>,
  exitCode: number | null = 1,
): ExecOutcome {
  return { stdout: "", stderr, exitCode, error, durationMs: 38 };
}

/** What an util-linux before 2.37 answers when asked for `MOUNTPOINTS`. */
function unknownColumn(): ExecOutcome {
  return failed("lsblk: unknown column: MOUNTPOINTS\n", "failed");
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

describe("parseLsblk", () => {
  it("reports pass when the root file system has a crypt ancestor", () => {
    const result = parseLsblk(succeeded(ENCRYPTED), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("disk_encryption");
    expect(result.evidence).toEqual({
      command: LSBLK_COMMAND,
      exitCode: 0,
      stdout: ENCRYPTED,
      stderr: "",
      durationMs: 46,
    });
  });

  it("reports fail when the tree is readable and the root is not encrypted", () => {
    const result = parseLsblk(succeeded(PLAIN_ROOT), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reads a real lsblk tree whose root sits on a plain disk", () => {
    const result = parseLsblk(succeeded(CAPTURED_PLAIN_ROOT), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports unknown, not fail, when no device carries the root", () => {
    const result = parseLsblk(succeeded(NO_ROOT), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when lsblk prints something that is not JSON", () => {
    const result = parseLsblk(succeeded("NAME TYPE MOUNTPOINT\nsda disk\n"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when lsblk prints nothing", () => {
    const result = parseLsblk(succeeded(""), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown when lsblk is not installed", () => {
    const result = parseLsblk(failed("", "not_found", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBeNull();
  });

  it("reports unknown with the matching reason when sysfs is not readable", () => {
    const result = parseLsblk(
      failed("lsblk: /sys/block: Permission denied", "permission_denied"),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown when the command times out", () => {
    const result = parseLsblk(failed("", "timed_out", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("timed_out");
  });
});

describe("parseLsblk evidence", () => {
  it("counts a file system mounted straight from the crypt device", () => {
    const direct = `{"blockdevices":[{"name":"luks-root","type":"crypt","mountpoint":"/"}]}`;

    const result = parseLsblk(succeeded(direct), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
  });

  it("finds the root across every mountpoint a device has", () => {
    const result = parseLsblk(succeeded(BIND_MOUNTED_PLAIN_ROOT), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("counts the crypt ancestor when a bind mount hid the singular root", () => {
    const result = parseLsblk(succeeded(BIND_MOUNTED_ENCRYPTED_ROOT), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
  });

  it("records the branch the server rule reads when the singular root is hidden", () => {
    const result = parseLsblk(succeeded(BIND_MOUNTED_PLAIN_ROOT), OBSERVED_AT);

    expect(result.evidence.stdout.length).toBeLessThanOrEqual(2000);
    expect(JSON.parse(result.evidence.stdout)).toEqual({
      blockdevices: [
        {
          name: "sda",
          type: "disk",
          mountpoint: null,
          children: [{ name: "sda2", type: "part", mountpoint: "/" }],
        },
      ],
    });

    // What the agent records must reach the same verdict on its own, as the server reads it.
    const again = parseLsblk(succeeded(result.evidence.stdout), OBSERVED_AT);

    expect(again.status).toBe("fail");
  });

  it("keeps the evidence parseable when the tree is too long to store", () => {
    const loops = Array.from({ length: 40 }, (_, index) => ({
      name: `loop${index}`,
      type: "loop",
      mountpoint: `/snap/package-${index}/1`,
    }));

    const tree = JSON.stringify({
      blockdevices: [...loops, { name: "nvme0n1", type: "disk", mountpoint: "/" }],
    });

    expect(tree.length).toBeGreaterThan(2000);

    const result = parseLsblk(succeeded(tree), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.evidence.stdout.length).toBeLessThanOrEqual(2000);
    expect(JSON.parse(result.evidence.stdout)).toEqual({
      blockdevices: [{ name: "nvme0n1", type: "disk", mountpoint: "/" }],
    });
  });
});

describe("linuxDiskEncryption.run", () => {
  it("runs the fixed lsblk with a JSON tree and no shell", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({ command, args, timeoutMs: options.timeoutMs });

      return succeeded(ENCRYPTED);
    };

    const result = await linuxDiskEncryption.run(contextFor(exec));

    expect(calls).toEqual([
      {
        command: LSBLK_PATH,
        args: [...LSBLK_ARGS],
        timeoutMs: LSBLK_TIMEOUT_MS,
      },
    ]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(LSBLK_COMMAND);
  });

  it("retries the older columns when util-linux does not know MOUNTPOINTS", async () => {
    const calls: Array<readonly string[]> = [];

    const exec: ExecRunner = async (command, args) => {
      calls.push(args);

      return args.includes("NAME,TYPE,MOUNTPOINT,MOUNTPOINTS")
        ? unknownColumn()
        : succeeded(ENCRYPTED);
    };

    const result = await linuxDiskEncryption.run(contextFor(exec));

    expect(calls).toEqual([[...LSBLK_ARGS], [...LEGACY_LSBLK_ARGS]]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(LEGACY_LSBLK_COMMAND);
  });

  it("does not retry a read that failed for another reason", async () => {
    let calls = 0;

    const exec: ExecRunner = async () => {
      calls += 1;

      return failed("lsblk: /sys/block: Permission denied", "permission_denied");
    };

    const result = await linuxDiskEncryption.run(contextFor(exec));

    expect(calls).toBe(1);
    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });
});

describe("linuxDiskEncryption copy", () => {
  it("has no fix button: a person cannot turn LUKS on from the agent", () => {
    expect(linuxDiskEncryption.fix).toBeUndefined();
  });

  it("shows On, Off and Unknown in the window's column", () => {
    expect(columnValue(ENCRYPTED)).toBe("On");
    expect(columnValue(PLAIN_ROOT)).toBe("Off");
    expect(columnValue("")).toBe("Unknown");
  });
});

/** The window's right-hand column for one reading. */
function columnValue(stdout: string) {
  return linuxDiskEncryption.value(parseLsblk(succeeded(stdout), OBSERVED_AT));
}
