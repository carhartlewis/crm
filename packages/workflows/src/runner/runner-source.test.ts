import { describe, expect, test } from "bun:test";
import { inlineRunner } from "./inline.ts";
import { RUNNER_SOURCE } from "./runner-source.generated.ts";

const read = (name: string) => Bun.file(new URL(`./${name}`, import.meta.url)).text();

describe("RUNNER_SOURCE", () => {
  test("matches runner.ts and constants.ts (run `bun run generate:runner-source` when this fails)", async () => {
    expect(RUNNER_SOURCE).toBe(inlineRunner(await read("runner.ts"), await read("constants.ts")));
  });

  test("imports only node: modules", () => {
    const specifiers = [...RUNNER_SOURCE.matchAll(/^import [^;]* from "([^"]+)";$/gm)].map(
      (match) => match[1],
    );

    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.every((name) => name?.startsWith("node:"))).toBe(true);
  });

  test("fails loudly when runner.ts stops importing ./constants.ts", () => {
    expect(() => inlineRunner("const a = 1;\n", "")).toThrow("./constants.ts");
  });
});
