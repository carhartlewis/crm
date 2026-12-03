import { describe, expect, test } from "bun:test";
import {
  CHECK_ROOT,
  type CheckSandbox,
  checkStep,
  NODE_SHIM,
  parseCheckOutput,
} from "./check-step.ts";
import { fakeApi } from "./testing/fake-api.ts";

function fakeSandbox(result: { exitCode: number; stdout: string; stderr?: string }) {
  const files = new Map<string, string>();
  const commands: { command: string; workingDirectory?: string | undefined }[] = [];

  const sandbox: CheckSandbox = {
    run: async ({ command, workingDirectory }) => {
      commands.push({ command, workingDirectory });

      return command.startsWith("bun check")
        ? { stderr: "", ...result }
        : { exitCode: 0, stdout: "", stderr: "" };
    },
    writeTextFile: async ({ path, content }) => {
      files.set(path, content);
    },
  };

  return { sandbox, files, commands };
}

const OUTPUT = `Found 2 errors in 2 files, checked 91 files [33ms]
load.ts(4,43): error TS2322: Type 'number' is not assignable to type 'string'.
sdk.d.ts(1,1): error TS1005: Something in the types.
load.ts(7,3): error TS2345: Argument of type '{ x: 1; }' is not assignable to parameter of type 'Y'.
  Object literal may only specify known properties.
`;

describe("check_step", () => {
  test("parses bun check's one-line errors and joins later lines", () => {
    expect(parseCheckOutput(OUTPUT)).toEqual([
      {
        file: "load.ts",
        line: 4,
        column: 43,
        code: "TS2322",
        message: "Type 'number' is not assignable to type 'string'.",
      },
      { file: "sdk.d.ts", line: 1, column: 1, code: "TS1005", message: "Something in the types." },
      {
        file: "load.ts",
        line: 7,
        column: 3,
        code: "TS2345",
        message:
          "Argument of type '{ x: 1; }' is not assignable to parameter of type 'Y'. Object literal may only specify known properties.",
      },
    ]);
  });

  test("writes the SDK types, the shim and the saved code, and runs bun check", async () => {
    const { api } = fakeApi({
      sdkTypes: async () => ({ ok: true, value: "interface CompTools {}" }),
    });

    const { sandbox, files, commands } = fakeSandbox({ exitCode: 0, stdout: "✓ No type errors" });

    expect(await checkStep({ api, sandbox: async () => sandbox }, { key: "load" })).toEqual({
      ok: true,
      key: "load",
      errors: [],
    });

    const dir = `${CHECK_ROOT}/load`;

    expect(files.get(`${dir}/sdk.d.ts`)).toBe("interface CompTools {}");
    expect(files.get(`${dir}/node.d.ts`)).toBe(NODE_SHIM);
    expect(files.get(`${dir}/load.ts`)).toBe("export default async function () {}\n");
    expect(JSON.parse(files.get(`${dir}/tsconfig.json`) ?? "{}").compilerOptions.strict).toBe(true);
    expect(commands.at(-1)).toEqual({
      command: "bun check --no-script --no-pretty --project tsconfig.json",
      workingDirectory: dir,
    });
  });

  test("returns the step's errors first", async () => {
    const { api } = fakeApi();
    const { sandbox } = fakeSandbox({ exitCode: 1, stdout: OUTPUT });

    const result = await checkStep(
      { api, sandbox: async () => sandbox },
      { key: "load", code: "x" },
    );

    expect(result).toMatchObject({
      ok: false,
      code: "type_errors",
      count: 3,
      errors: [
        { line: 4, code: "TS2322" },
        { line: 7, code: "TS2345" },
        { line: 1, file: "sdk.d.ts" },
      ],
    });
  });

  test("checks given code without reading the saved step", async () => {
    const { api, calls } = fakeApi();
    const { sandbox, files } = fakeSandbox({ exitCode: 0, stdout: "" });

    await checkStep({ api, sandbox: async () => sandbox }, { key: "load", code: "const a = 1;" });

    expect(calls.map((call) => call.method)).toEqual(["sdkTypes"]);
    expect(files.get(`${CHECK_ROOT}/load/load.ts`)).toBe("const a = 1;");
  });

  test("an agent step has no code to check", async () => {
    const { api } = fakeApi({
      readStep: async (key) => ({ ok: true, value: { key, code: null, node: {} } }),
    });

    const { sandbox, commands } = fakeSandbox({ exitCode: 0, stdout: "" });

    expect(
      await checkStep({ api, sandbox: async () => sandbox }, { key: "research" }),
    ).toMatchObject({
      ok: false,
      code: "no_code",
    });
    expect(commands).toEqual([]);
  });

  test("a check that could not run says so", async () => {
    const { api } = fakeApi();

    const { sandbox } = fakeSandbox({
      exitCode: 127,
      stdout: "",
      stderr: "bun: command not found",
    });

    expect(await checkStep({ api, sandbox: async () => sandbox }, { key: "load" })).toMatchObject({
      ok: false,
      code: "check_failed",
      message: expect.stringContaining("command not found"),
    });
  });
});
