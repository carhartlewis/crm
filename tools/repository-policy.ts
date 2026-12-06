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
