import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  authoredJavaScript,
  competingConfigFiles,
  easeInUses,
  envReads,
  type PolicyWorkspace,
  type WorkspaceManifest,
  workspacePolicyProblems,
} from "./repository-policy";

const root = resolve(import.meta.dir, "..");

const source: PolicyWorkspace = {
  path: "packages/example",
  hasSource: true,
  manifest: {
    name: "@comp/example",
    scripts: { "check-types": "bun check --no-script" },
    exports: { ".": "./src/index.ts" },
  },
};

function changed(manifest: Partial<WorkspaceManifest>): PolicyWorkspace {
  return { ...source, manifest: { ...source.manifest, ...manifest } };
}

function withDependency(path: string, name: string): PolicyWorkspace {
  return { ...source, path, manifest: { ...source.manifest, dependencies: { [name]: "1.0.0" } } };
}

describe("repository engineering policy", () => {
  test("allows JIT sources and configuration-only workspaces", () => {
    expect(
      workspacePolicyProblems([
        source,
        { path: "packages/config", hasSource: false, manifest: { name: "config" } },
      ]),
    ).toEqual([]);
  });

  test.each([
    undefined,
    { "check-types": "tsc --noEmit" },
    { "check-types": "bun check --no-script || true" },
  ])("rejects missing, substituted or masked source typechecks", (scripts) => {
    expect(workspacePolicyProblems([changed({ scripts })])).toContain(
      "packages/example: source workspaces must run bun check --no-script in check-types",
    );
  });

  test.each([
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ] as const)("rejects registry versions of local packages in %s", (kind) => {
    const consumer = {
      path: "apps/consumer",
      hasSource: false,
      manifest: { name: "consumer", [kind]: { "@comp/example": "^1" } },
    };

    expect(workspacePolicyProblems([source, consumer])).toContain(
      "apps/consumer: @comp/example must use workspace:*",
    );
    expect(
      workspacePolicyProblems([
        source,
        { ...consumer, manifest: { name: "consumer", [kind]: { "@comp/example": "workspace:*" } } },
      ]),
    ).toEqual([]);
  });

  test.each(["./dist/index.js", "./dist/index.d.ts", "./src/index.js", "./unknown.json"])(
    "rejects compiled or undeclared data export %s",
    (target) => {
      expect(workspacePolicyProblems([changed({ exports: { ".": target } })])).toContain(
        "packages/example: export . must target TypeScript source",
      );
    },
  );

  test("rejects a package build prerequisite", () => {
    expect(
      workspacePolicyProblems([
        changed({ scripts: { ...source.manifest.scripts, build: "bun build src/index.ts" } }),
      ]),
    ).toContain("packages/example: JIT packages must not require a build step");
  });

  test.each([
    "eslint",
    "prettier",
    "eslint-plugin-react",
    "@typescript-eslint/parser",
    "@company/prettier-config",
  ])("rejects overlapping tool dependency %s", (name) => {
    expect(
      workspacePolicyProblems([changed({ devDependencies: { [name]: "1" } })]).some((problem) =>
        problem.includes("overlapping lint/format dependency"),
      ),
    ).toBe(true);
  });

  test("detects nested configuration files while accepting repository tools", () => {
    expect(
      competingConfigFiles([
        ".oxlintrc.json",
        "biome.json",
        "apps/new/.eslintrc",
        "packages/new/prettier.config.ts",
        "eslint.config.mjs",
      ]),
    ).toEqual(["apps/new/.eslintrc", "packages/new/prettier.config.ts", "eslint.config.mjs"]);
    expect(workspacePolicyProblems([changed({ eslintConfig: {} })])).toHaveLength(1);
    expect(workspacePolicyProblems([changed({ prettier: {} })])).toHaveLength(1);
  });

  test("all actual workspaces satisfy policy", async () => {
    const manifest: WorkspaceManifest & { workspaces: string[] } = await Bun.file(
      resolve(root, "package.json"),
    ).json();

    const paths = manifest.workspaces.flatMap((pattern) => [
      ...new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root }),
    ]);

    const workspaces = await Promise.all(
      paths.map(async (path) => {
        const directory = path.slice(0, -"/package.json".length);
        const workspace: WorkspaceManifest = await Bun.file(resolve(root, path)).json();

        return {
          path: directory,
          hasSource: [
            ...new Bun.Glob("**/*.{ts,tsx}").scanSync({
              cwd: resolve(root, directory),
              followSymlinks: false,
            }),
          ].some(
            (file) =>
              // Declaration-only packages (shared ambient types) have nothing to compile.
              !file.endsWith(".d.ts") &&
              !file
                .split("/")
                .some((part) => ["node_modules", "dist", "build", "out"].includes(part)),
          ),
          manifest: workspace,
        };
      }),
    );

    expect(workspaces.length).toBeGreaterThan(0);
    expect(
      workspacePolicyProblems([{ path: ".", hasSource: false, manifest }, ...workspaces]),
    ).toEqual([]);

    const configPaths = [".", ...workspaces.map(({ path }) => path)].flatMap((path) =>
      [
        ...new Bun.Glob("{.eslintrc*,eslint.config.*,.prettierrc*,prettier.config.*}").scanSync({
          cwd: resolve(root, path),
          dot: true,
        }),
      ].map((file) => `${path}/${file}`),
    );

    expect(competingConfigFiles(configPaths)).toEqual([]);
  });

  test("Biome formats without competing lint or assist rewrites", async () => {
    const config = await Bun.file(resolve(root, "biome.json")).json();
    expect(config.linter.enabled).toBe(false);
    expect(config.assist.enabled).toBe(false);
    expect(config.formatter.enabled).toBe(true);
  });

  test("internal code is TypeScript or JSON, never authored JavaScript", async () => {
    expect(
      authoredJavaScript([
        "apps/x/a.mjs",
        "tools/b.cjs",
        "apps/agent/.output/c.mjs",
        "apps/x/d.ts",
      ]),
    ).toEqual(["apps/x/a.mjs", "tools/b.cjs"]);

    const tracked = (await gitLines(["ls-files", "apps", "packages", "tools"])) ?? [];

    expect(authoredJavaScript(tracked)).toEqual([]);
  });

  test("UI motion never uses ease-in", async () => {
    expect(
      easeInUses([
        { path: "a.tsx", text: 'x\nclassName="ease-in duration-150"\nease-in-out\nease-out' },
      ]),
    ).toEqual(["a.tsx:2"]);

    const tracked = ((await gitLines(["ls-files", "apps", "packages"])) ?? []).filter(
      (path) => /\.(?:tsx?|css)$/.test(path) && !path.includes("/node_modules/"),
    );

    const files = await Promise.all(
      tracked.map(async (path) => ({ path, text: await Bun.file(resolve(root, path)).text() })),
    );

    expect(easeInUses(files)).toEqual([]);
  });

  test("replaced dependencies stay out", () => {
    expect(workspacePolicyProblems([withDependency("apps/web", "vite")])).toHaveLength(1);
    expect(workspacePolicyProblems([withDependency("packages/core", "ioredis")])).toHaveLength(1);
    expect(workspacePolicyProblems([withDependency("apps/api", "@trigger.dev/sdk")])).toHaveLength(
      1,
    );
    expect(workspacePolicyProblems([withDependency("apps/agent", "redis")])).toEqual([]);
  });

  test("packages/core never reads the environment", async () => {
    expect(envReads([{ path: "a.ts", text: "const a = 1;\nconst b = process.env.X;" }])).toEqual([
      "a.ts:2",
    ]);

    const tracked = ((await gitLines(["ls-files", "packages/core/src"])) ?? []).filter((path) =>
      /(?<!\.test)\.tsx?$/.test(path),
    );

    const files = await Promise.all(
      tracked.map(async (path) => ({ path, text: await Bun.file(resolve(root, path)).text() })),
    );

    expect(envReads(files)).toEqual([]);
  });
});

async function gitLines(args: string[]) {
  const child = Bun.spawn(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore" });
  const output = await new Response(child.stdout).text();

  return (await child.exited) === 0 ? output.split("\n").filter(Boolean) : null;
}
