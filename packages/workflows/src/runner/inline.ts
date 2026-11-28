/**
 * The runner as one file: runner.ts with its `./constants.ts` import replaced by the constants
 * themselves (without `export`). The runner runs where no package resolves, so it must be whole.
 */
export function inlineRunner(runner: string, constants: string): string {
  const importLine = /^import \{[^}]*\} from "\.\/constants\.ts";\n/m;

  if (!importLine.test(runner)) throw new Error('runner.ts must import from "./constants.ts".');

  const inlined = constants.replace(/^export /gm, "");

  return runner.replace(importLine, () => `${inlined}\n`);
}
