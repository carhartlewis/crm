import { describe, expect, test } from "bun:test";
import {
  headOfLog,
  RUNNER_PATH,
  type RunStepInput,
  runStep,
  runStepInput,
  type StepSandbox,
  stepNetworkPolicy,
  stepLimitSeconds,
  stepSessionKey,
  stoppedAtLimit,
} from "./run-step.ts";

const input: RunStepInput = {
  runId: "wfr_1",
  nodeKey: "load",
  preview: true,
  code: "export default async () => ({ ok: true });",
  inputs: { event: { subjectId: "com_1" } },
  grants: [{ tool: "get_company" }],
  token: "comp1.secret",
  apiUrl: "https://api.comp.test",
};

/** A sandbox that keeps files in memory and records what happened, in order. */
function fakeSandbox(answer: (command: string, files: Map<string, string>) => number) {
  const files = new Map<string, string>();
  const steps: string[] = [];

  const sandbox: StepSandbox = {
    spawn() {
      throw new Error("Unexpected local step");
    },
    async run({ command }) {
      steps.push(`run ${command.split(" ")[0]}`);
      const exitCode = answer(command, files);

      return { exitCode, stdout: command.includes("bun ") ? "hello\n" : "", stderr: "" };
    },
    async writeTextFile({ path, content }) {
      steps.push(`write ${path}`);
      files.set(path, content);
    },
    async readTextFile({ path }) {
      return files.get(path) ?? null;
    },
    async removePath({ path }) {
      steps.push(`remove ${path}`);
      files.delete(path);
    },
    async setNetworkPolicy(policy) {
      steps.push(`policy ${JSON.stringify(policy)}`);
    },
  };

  return { sandbox, files, steps };
}

describe("runStep", () => {
  test("a loopback API receives the sandbox SDK call through the agent with step-only authorization", async () => {
    const calls: string[][] = [];

    const api = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        calls.push([
          request.method,
          new URL(request.url).pathname,
          request.headers.get("authorization") ?? "",
          request.headers.get("x-comp-preview") ?? "",
          await request.text(),
        ]);

        return Response.json({ ok: true, output: "sample" });
      },
    });

    const { sandbox, steps, files } = fakeSandbox(() => 0);
    const body = JSON.stringify({ seq: 1, tool: "get_company", input: { id: "sample" } });
    let reply = "";

    const spawn: StepSandbox["spawn"] = async (command) => {
      expect(command.stdin).toBe(true);
      expect(command.env?.["COMP_STEP_STDIO"]).toBe("1");
      expect(files.get("/work/load/in.json")).not.toContain(input.token);

      return {
        stdout: new Blob([body + "\n"]).stream(),
        stderr: new Blob([]).stream(),
        stdin: new WritableStream({
          write(chunk) {
            reply += new TextDecoder().decode(chunk);
          },
        }),
        wait: async () => ({ exitCode: 0 }),
        kill: async () => undefined,
      };
    };

    try {
      await runStep({ ...sandbox, spawn }, { ...input, apiUrl: api.url.origin }, "// runner");
      expect(steps[0]).toBe('policy "deny-all"');
      expect(calls).toEqual([
        ["POST", "/api/agent/workflows/step-tool", "Bearer comp1.secret", "1", body],
      ]);
      expect(JSON.parse(reply)).toEqual([200, JSON.stringify({ ok: true, output: "sample" })]);
    } finally {
      await api.stop(true);
    }
  });

  test("opens only the API host, then writes the files and returns the runner's envelope", async () => {
    const { sandbox, files, steps } = fakeSandbox((command, current) => {
      if (command.includes("bun ")) {
        // The runner reads its input and writes the envelope beside it.
        expect(JSON.parse(current.get("/work/load/in.json") ?? "{}")).toMatchObject({
          token: "comp1.secret",
          preview: true,
          inputs: input.inputs,
        });
        current.set("/work/load/out.json", JSON.stringify({ status: "ok", output: { a: 1 } }));
      }

      return 0;
    });

    const result = await runStep(sandbox, input, "// runner");

    expect(result).toEqual({
      envelope: { status: "ok", output: { a: 1 } },
      exitCode: 0,
      timedOut: false,
      log: "hello\n",
    });
    expect(steps[0]).toBe(`policy {"allow":{"api.comp.test":[]}}`);
    expect(files.get(RUNNER_PATH)).toBe("// runner");
    expect(files.get("/work/load/load.ts")).toBe(input.code);
    // The token file never stays in the sandbox, which lives on for retries.
    expect(files.has("/work/load/in.json")).toBe(false);
    // Then the sandbox is closed again, so nothing the step left behind reaches the API.
    expect(steps.slice(-2)).toEqual(["remove /work/load/in.json", `policy "deny-all"`]);
  });

  test("a step that ignored TERM and was killed at the limit is reported as timed out", async () => {
    let clock = 0;

    const { sandbox } = fakeSandbox((command) => {
      if (!command.includes("bun ")) return 0;

      clock += 280_000;

      return 137;
    });

    const result = await runStep(sandbox, input, "// runner", { now: () => clock });

    expect(result.timedOut).toBe(true);
  });

  test("stops before writing anything when the step folders cannot be made", async () => {
    const { sandbox, files } = fakeSandbox((command) => (command.startsWith("sudo") ? 1 : 0));

    await expect(runStep(sandbox, input, "// runner")).rejects.toThrow("step folders");
    expect(files.size).toBe(0);
  });

  test("a failure to close the network does not hide the step's result", async () => {
    const { sandbox } = fakeSandbox(() => 0);
    const open = sandbox.setNetworkPolicy.bind(sandbox);

    sandbox.setNetworkPolicy = async (policy) => {
      if (policy === "deny-all") throw new Error("policy service down");

      await open(policy);
    };

    expect((await runStep(sandbox, input, "// runner")).exitCode).toBe(0);
  });

  test("a runner that writes no envelope returns null and its exit code", async () => {
    const { sandbox } = fakeSandbox((command) => (command.includes("bun ") ? 1 : 0));

    const result = await runStep(sandbox, input, "// runner");

    expect(result.envelope).toBeNull();
    expect(result.exitCode).toBe(1);
    expect(result.timedOut).toBe(false);
  });

  test("an envelope left from an earlier attempt is removed before the step runs", async () => {
    const { sandbox, files } = fakeSandbox(() => 0);

    files.set("/work/load/out.json", JSON.stringify({ status: "ok", output: "stale" }));

    expect((await runStep(sandbox, input, "// runner")).envelope).toBeNull();
  });

  test("a step stopped at its time limit is reported as timed out", async () => {
    const { sandbox } = fakeSandbox((command) => (command.includes("bun ") ? 124 : 0));

    expect((await runStep(sandbox, input, "// runner")).timedOut).toBe(true);
  });

  test("the step's limit counts the sandbox's start, so the call ends before the platform cuts it", async () => {
    const commands: string[] = [];
    const clock = 1_000_000;

    const { sandbox } = fakeSandbox((command) => {
      commands.push(command);

      return 0;
    });

    // The route got the request 60 s ago; the sandbox spent them starting.
    await runStep(sandbox, { ...input, receivedAt: clock - 60_000 }, "// runner", {
      now: () => clock,
    });

    const step = commands.find((command) => command.includes("bun "));
    const limit = Number(step?.match(/^timeout -k 5 (\d+) bun /)?.[1]);

    expect(limit).toBe(stepLimitSeconds(60_000));
    // The step, `timeout`'s KILL grace and the work after it all fit in a 300 s function.
    expect(60 + limit + 5).toBeLessThan(300);
  });

  test("a sandbox that took nearly the whole call to start runs no step code", async () => {
    const commands: string[] = [];
    const clock = 1_000_000;

    const { sandbox, files } = fakeSandbox((command) => {
      commands.push(command);

      return 0;
    });

    await expect(
      runStep(sandbox, { ...input, receivedAt: clock - 280_000 }, "// runner", {
        now: () => clock,
      }),
    ).rejects.toThrow("did not run");
    expect(commands.some((command) => command.includes("bun "))).toBe(false);
    expect(files.has("/work/load/in.json")).toBe(false);
  });

  test("the token file is removed when the run throws", async () => {
    const { sandbox, files } = fakeSandbox((command) => {
      if (command.includes("bun ")) throw new Error("sandbox gone");

      return 0;
    });

    await expect(runStep(sandbox, input, "// runner")).rejects.toThrow("sandbox gone");
    expect(files.has("/work/load/in.json")).toBe(false);
  });
});

describe("stoppedAtLimit", () => {
  test("124 is always a timeout; 137 only at the limit, not an earlier kill", () => {
    expect(stoppedAtLimit(124, 1_000)).toBe(true);
    expect(stoppedAtLimit(137, 300_000)).toBe(true);
    expect(stoppedAtLimit(137, 20_000)).toBe(false);
    expect(stoppedAtLimit(1, 400_000)).toBe(false);
  });
});

describe("stepLimitSeconds", () => {
  test("never more than the spec's 5 minutes, and always inside the call's budget", () => {
    expect(stepLimitSeconds(0, 3_600_000)).toBe(300);
    expect(stepLimitSeconds(0)).toBeLessThan(290);
    expect(stepLimitSeconds(100_000)).toBe(stepLimitSeconds(0) - 100);
  });
});

describe("stepSessionKey", () => {
  test("gives each item of an each step its own session", () => {
    expect(stepSessionKey({ runId: "wfr_1", nodeKey: "fill" })).toBe("wfr_1:fill");
    expect(stepSessionKey({ runId: "wfr_1", nodeKey: "fill", itemIndex: 0 })).toBe("wfr_1:fill:0");
    expect(stepSessionKey({ runId: "wfr_1", nodeKey: "fill", itemIndex: 3 })).not.toBe(
      stepSessionKey({ runId: "wfr_1", nodeKey: "fill", itemIndex: 4 }),
    );
  });
});

describe("runStepInput", () => {
  test("accepts an item index, and only a whole number from 0", () => {
    expect(runStepInput.safeParse({ ...input, itemIndex: 2 }).success).toBe(true);
    expect(runStepInput.safeParse({ ...input, itemIndex: -1 }).success).toBe(false);
    expect(runStepInput.safeParse({ ...input, itemIndex: 1.5 }).success).toBe(false);
  });

  test("refuses keys that would leave the step's folder", () => {
    expect(runStepInput.safeParse({ ...input, nodeKey: "../etc" }).success).toBe(false);
    expect(runStepInput.safeParse({ ...input, runId: "a/b" }).success).toBe(false);
    expect(runStepInput.safeParse(input).success).toBe(true);
  });

  test("refuses an API URL that is not http or https", () => {
    expect(runStepInput.safeParse({ ...input, apiUrl: "file:///etc/passwd" }).success).toBe(false);
  });
});

describe("stepNetworkPolicy", () => {
  test("allows the API's host without its port", () => {
    expect(stepNetworkPolicy("http://localhost:3001/api")).toEqual({ allow: { localhost: [] } });
  });
});

describe("headOfLog", () => {
  test("keeps a short log whole", () => {
    expect(headOfLog("one line\n", 100)).toBe("one line\n");
  });

  test("keeps the first bytes of a long log, without half a character", () => {
    const log = headOfLog(`ab${"é".repeat(10)}`, 5);

    expect(log.startsWith("abé")).toBe(true);
    expect(log).not.toContain("�");
    expect(log).toContain("log cut at 5 bytes");
  });
});
