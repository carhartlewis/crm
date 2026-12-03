import { refusalOutput } from "./editor-tools.ts";
import type { WorkflowApi } from "./workflow-api.ts";

/**
 * `check_step` (spec 6): typechecks one step's code in the agent's sandbox against the step SDK's
 * types for this workflow's tools (`GET /sdk-types`, built by `sdkTypes()`). The sandbox only
 * runs `bun check`; it needs no network, and no step code runs. The sandbox comes in from the
 * caller, so tests pass a fake.
 */

/** The part of eve's sandbox handle a typecheck uses. */
export interface CheckSandbox {
  run(options: {
    command: string;
    workingDirectory?: string;
    signal?: AbortSignal;
  }): PromiseLike<{ exitCode: number; stdout: string; stderr: string }>;
  writeTextFile(options: { path: string; content: string }): PromiseLike<void>;
}

/** Where each check writes its files; one folder per step, so checks do not share files. */
export const CHECK_ROOT = "/tmp/comp-check";

/** The longest a typecheck may run. */
const CHECK_TIMEOUT_MS = 90_000;

/** The most errors the model gets back; the count says how many there were. */
const MAX_ERRORS = 30;

/**
 * Step code may import `node:` modules. The sandbox has no Node types, so each `node:` import is
 * typed loosely instead of failing the check.
 */
export const NODE_SHIM = `declare module "node:*";\n`;

export const CHECK_TSCONFIG = JSON.stringify(
  {
    compilerOptions: {
      strict: true,
      noEmit: true,
      target: "ESNext",
      module: "Preserve",
      moduleResolution: "Bundler",
      lib: ["ESNext", "DOM"],
      types: [],
      skipLibCheck: false,
    },
    include: ["*.ts"],
  },
  null,
  2,
);

export interface TypeError {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly code: string;
  readonly message: string;
}

const ERROR_LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

/** The errors in `bun check --no-pretty` output; a message's later lines join its first. */
export function parseCheckOutput(output: string): TypeError[] {
  const errors: TypeError[] = [];

  for (const line of output.split("\n")) {
    const match = ERROR_LINE.exec(line);

    if (match) {
      errors.push({
        file: match[1] ?? "",
        line: Number(match[2]),
        column: Number(match[3]),
        code: match[4] ?? "",
        message: match[5] ?? "",
      });
      continue;
    }

    const last = errors.at(-1);

    if (last && /^\s+\S/.test(line)) {
      errors[errors.length - 1] = { ...last, message: `${last.message} ${line.trim()}` };
    }
  }

  return errors;
}

export interface CheckStepInput {
  readonly key: string;
  /** Code to check instead of the step's saved code, such as a change not saved yet. */
  readonly code?: string | undefined;
}

export interface CheckStepDeps {
  readonly api: WorkflowApi;
  readonly sandbox: () => Promise<CheckSandbox>;
  readonly signal?: AbortSignal;
}

export async function checkStep(deps: CheckStepDeps, input: CheckStepInput) {
  let code = input.code;

  if (code === undefined) {
    const step = await deps.api.readStep(input.key);

    if (!step.ok) return refusalOutput(step);

    if (step.value.code === null) {
      return {
        ok: false as const,
        code: "no_code",
        message: "This step has no code: it is an agent step, or its code is not written yet.",
      };
    }

    code = step.value.code;
  }

  const types = await deps.api.sdkTypes();

  if (!types.ok) return refusalOutput(types);

  const sandbox = await deps.sandbox();
  const dir = `${CHECK_ROOT}/${input.key}`;
  const stepFile = `${input.key}.ts`;

  const made = await sandbox.run({ command: `rm -rf ${dir} && mkdir -p ${dir}` });

  if (made.exitCode !== 0) throw new Error("The typecheck folder could not be made.");

  await sandbox.writeTextFile({ path: `${dir}/tsconfig.json`, content: CHECK_TSCONFIG });
  await sandbox.writeTextFile({ path: `${dir}/sdk.d.ts`, content: types.value });
  await sandbox.writeTextFile({ path: `${dir}/node.d.ts`, content: NODE_SHIM });
  await sandbox.writeTextFile({ path: `${dir}/${stepFile}`, content: code });

  const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);

  const result = await sandbox.run({
    command: "bun check --no-script --no-pretty --project tsconfig.json",
    workingDirectory: dir,
    signal: deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout,
  });

  const output = `${result.stdout}\n${result.stderr}`;
  const errors = parseCheckOutput(output);

  if (result.exitCode === 0 && errors.length === 0) {
    return { ok: true as const, key: input.key, errors: [] };
  }

  if (errors.length === 0) {
    return {
      ok: false as const,
      code: "check_failed",
      message: `The typecheck did not run: ${output.trim().slice(0, 500)}`,
    };
  }

  const ordered = [
    // The step's own errors first: those are the ones to fix.
    ...errors.filter((error) => error.file === stepFile),
    ...errors.filter((error) => error.file !== stepFile),
  ];

  return {
    ok: false as const,
    code: "type_errors",
    key: input.key,
    count: errors.length,
    // The step's own file is named once, in `key`; other files are named on their errors.
    errors: ordered.slice(0, MAX_ERRORS).map((error) => ({
      file: error.file === stepFile ? undefined : error.file,
      line: error.line,
      column: error.column,
      code: error.code,
      message: error.message,
    })),
    next: "Fix these in the step's code with edit_workflow, then call check_step again.",
  };
}
