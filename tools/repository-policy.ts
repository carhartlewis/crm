export interface WorkspaceManifest {
  name: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  exports?: Record<string, string>;
  eslintConfig?: object;
  prettier?: object | string;
}

export interface PolicyWorkspace {
  path: string;
  hasSource: boolean;
  manifest: WorkspaceManifest;
}

// These are data/style exports, not compiled JavaScript entry points.
const assetExports = new Map([
  ["@comp/ui:./globals.css", "./src/styles/globals.css"],
  ["@comp/core:./migrations/rename-comp", "./migrations/app/20261203T2007_rename_comp/ops.json"],
]);

export function workspacePolicyProblems(workspaces: readonly PolicyWorkspace[]) {
  const names = new Set(workspaces.map(({ manifest }) => manifest.name));
  const problems: string[] = [];

  for (const { path, hasSource, manifest } of workspaces) {
    const issue = (message: string) => problems.push(`${path}: ${message}`);
    const typecheck = manifest.scripts?.["check-types"];

    if (hasSource && !/^bun check --no-script(?: --project [\w./-]+)?$/.test(typecheck ?? "")) {
      issue("source workspaces must run bun check --no-script in check-types");
    }

    for (const dependencies of [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.peerDependencies,
      manifest.optionalDependencies,
    ]) {
      for (const [name, version] of Object.entries(dependencies ?? {})) {
        if (names.has(name) && version !== "workspace:*") issue(`${name} must use workspace:*`);

        if (/(?:^|[/@-])(?:eslint|prettier)(?:$|[/@-])/.test(name))
          issue(`overlapping lint/format dependency ${name}`);

        const replaced = replacedDependency(path, name);

        if (replaced) issue(`${name}: ${replaced}`);
      }
    }

    if (manifest.eslintConfig !== undefined || manifest.prettier !== undefined) {
      issue("ESLint/Prettier package configuration overlaps Oxlint/Biome");
    }

    if (path.startsWith("packages/") && hasSource) {
      if (manifest.scripts?.build) issue("JIT packages must not require a build step");

      for (const [key, target] of Object.entries(manifest.exports ?? {})) {
        if (assetExports.get(`${manifest.name}:${key}`) === target) continue;

        if (
          !/^\.\/.*\.tsx?$/.test(target) ||
          /(?:^|\/)(?:dist|build|out)\/|\.d\.ts$/.test(target)
        ) {
          issue(`export ${key} must target TypeScript source`);
        }
      }
    }
  }

  return problems;
}

/** Dependencies the architecture replaced, and where the rule applies. */
function replacedDependency(path: string, name: string) {
  if (name === "vite" && !path.includes("/sandbox/"))
    return "the web app is bundled by Bun, not Vite";

  if (name.startsWith("@trigger.dev/"))
    return "workflows run on the BullMQ engine, not Trigger.dev";

  if (
    (name === "ioredis" || name === "redis") &&
    (path === "apps/api" || path.startsWith("packages/"))
  ) {
    return "use Bun's native RedisClient (createRedisKv, createBunRedisClient)";
  }

  return undefined;
}

/** `process.env` / `Bun.env` reads; `packages/core` gets configuration injected, never from env. */
export function envReads(files: readonly { path: string; text: string }[]) {
  return files.flatMap(({ path, text }) =>
    text
      .split("\n")
      .flatMap((line, index) =>
        /\b(?:process\.env|Bun\.env)\b/.test(line) ? [`${path}:${index + 1}`] : [],
      ),
  );
}

export function competingConfigFiles(paths: readonly string[]) {
  return paths.filter((path) =>
    /(?:^|\/)(?:\.eslintrc(?:\.[^/]+)?|eslint\.config\.[^/]+|\.prettierrc(?:\.[^/]+)?|prettier\.config\.[^/]+)$/.test(
      path,
    ),
  );
}

/** Tracked JavaScript sources; internal code and config are TypeScript or JSON. */
export function authoredJavaScript(trackedPaths: readonly string[]) {
  return trackedPaths.filter(
    (path) =>
      /^(?:apps|packages|tools)\//.test(path) &&
      /\.[cm]?js$/.test(path) &&
      !/(?:^|\/)(?:node_modules|dist|build|out|\.output|\.eve)\//.test(path),
  );
}

/** `ease-in` alone (not `ease-in-out`): UI motion never eases in. Returns `path:line` hits. */
export function easeInUses(files: readonly { path: string; text: string }[]) {
  return files.flatMap(({ path, text }) =>
    text
      .split("\n")
      .flatMap((line, index) =>
        /(?<![\w-])ease-in(?![\w-])/.test(line) ? [`${path}:${index + 1}`] : [],
      ),
  );
}

/** The most lines an API source file may have (ADR 0062). Tests have no limit. */
export const API_LINE_LIMIT = 350;

/** Source files allowed over the limit, with the reason each must stay whole. */
export const API_LINE_LIMIT_EXCEPTIONS: ReadonlyMap<string, string> = new Map();

const KEBAB_CASE_FILE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+)*\.ts$/;

/**
 * Problems with the API's and the contract's source files: a name that is not kebab-case, or a
 * non-test file over `API_LINE_LIMIT` lines without a listed exception.
 */
export function apiFileProblems(files: readonly { path: string; lines: number }[]) {
  return files.flatMap(({ path, lines }) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const problems: string[] = [];

    if (!KEBAB_CASE_FILE.test(name)) problems.push(`${path}: file names are kebab-case`);

    if (
      !name.endsWith(".test.ts") &&
      lines > API_LINE_LIMIT &&
      !API_LINE_LIMIT_EXCEPTIONS.has(path)
    ) {
      problems.push(`${path}: ${lines} lines, over the ${API_LINE_LIMIT}-line limit`);
    }

    return problems;
  });
}

/**
 * Non-test API files that import a test-support file (`testing.ts`). Test support may run
 * effects (ADR 0062), so only tests may use it.
 */
export function testSupportImports(files: readonly { path: string; text: string }[]) {
  return files.flatMap(({ path, text }) =>
    /\.test\.ts$|(?:^|\/)testing\.ts$/.test(path)
      ? []
      : text
          .split("\n")
          .flatMap((line, index) =>
            /from\s+["'][^"']*\/testing\.ts["']/.test(line) ? [`${path}:${index + 1}`] : [],
          ),
  );
}
