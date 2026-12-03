import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EnvFile, setupEnv } from "../setup-env/setup-env";

/**
 * `bun run infra:rename` (spec 4.1, step 3): moves local infrastructure from the compose project
 * `crm` to `comp`. Stop `turbo dev` (the API, the agent and the web app) first. It stops Electric,
 * saves Redis, renames the database `crm` to `comp` (`ALTER DATABASE`, never a drop), takes the
 * old containers down (the volumes keep their names, see compose.yaml), starts the `comp`
 * project with Redis's saved data, and points each `.env` at the new names. A second run changes
 * nothing. Then run `bun run rename:redis` and `bun run rename:storage`.
 */

export const OLD_PROJECT = "crm";
export const NEW_PROJECT = "comp";
const OLD_DATABASE = "crm";
const NEW_DATABASE = "comp";

/** The `.env` values the rename changes, only where they still hold the old local default. */
export const RENAME_ENV_FILES: readonly EnvFile[] = [
  {
    dir: "packages/core",
    upgrade: {
      DATABASE_URL: {
        from: "postgresql://postgres:postgres@localhost:55432/crm",
        to: "postgresql://postgres:postgres@localhost:55432/comp",
      },
    },
  },
  {
    dir: "apps/api",
    upgrade: {
      DATABASE_URL: {
        from: "postgresql://postgres:postgres@localhost:55432/crm",
        to: "postgresql://postgres:postgres@localhost:55432/comp",
      },
      ELECTRIC_SECRET: {
        from: "crm-local-electric-secret-change-me",
        to: "comp-local-electric-secret-change-me",
      },
      S3_BUCKET: { from: "crm", to: "comp" },
      S3_ACCESS_KEY_ID: { from: "crm-local", to: "comp-local" },
      S3_SECRET_ACCESS_KEY: { from: "crm-local-secret", to: "comp-local-secret" },
      S3_PUBLIC_URL: { from: "http://127.0.0.1:59000/crm", to: "http://127.0.0.1:59000/comp" },
    },
  },
];

/** Runs a command and returns whether it succeeded and what it printed. */
export type Shell = (command: string[]) => Promise<{ ok: boolean; stdout: string }>;

export interface RenameDeps {
  shell: Shell;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  /** A fresh directory for Redis's saved data. */
  tempDir: () => string;
}

const compose = (project: string, ...args: string[]) => [
  "docker",
  "compose",
  "-p",
  project,
  ...args,
];

async function must(deps: RenameDeps, command: string[]) {
  const result = await deps.shell(command);

  if (!result.ok) throw new Error(`infra:rename: \`${command.join(" ")}\` failed`);

  return result.stdout;
}

async function query(deps: RenameDeps, project: string, sql: string) {
  return must(
    deps,
    compose(
      project,
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-Atc",
      sql,
    ),
  );
}

async function waitForPostgres(deps: RenameDeps, project: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polls the container until it accepts connections.
    const ready = await deps.shell(
      compose(project, "exec", "-T", "postgres", "pg_isready", "-U", "postgres"),
    );

    if (ready.ok) return;

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await deps.sleep(1000);
  }

  throw new Error(`infra:rename: Postgres in project ${project} did not start`);
}

/** Renames the database in the project's running Postgres; nothing when it is already done. */
async function renameDatabase(deps: RenameDeps, project: string) {
  const names = (await query(deps, project, "SELECT datname FROM pg_database")).split("\n");

  if (!names.includes(OLD_DATABASE)) {
    deps.log(`infra:rename: database ${NEW_DATABASE} is in place`);

    return;
  }

  if (names.includes(NEW_DATABASE)) {
    throw new Error(
      `infra:rename: both databases ${OLD_DATABASE} and ${NEW_DATABASE} exist. Keep the one with your data and rename it by hand.`,
    );
  }

  await query(
    deps,
    project,
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${OLD_DATABASE}' AND pid <> pg_backend_pid()`,
  );
  await query(deps, project, `ALTER DATABASE ${OLD_DATABASE} RENAME TO ${NEW_DATABASE}`);
  deps.log(`infra:rename: renamed database ${OLD_DATABASE} to ${NEW_DATABASE}`);
}

async function containerId(deps: RenameDeps, project: string, service: string) {
  const result = await deps.shell(compose(project, "ps", "-a", "-q", service));

  return result.ok ? result.stdout.trim() : "";
}

/** Saves the old project's Redis to a file and returns its path, or null when there is none. */
async function saveRedis(deps: RenameDeps): Promise<string | null> {
  const id = await containerId(deps, OLD_PROJECT, "redis");

  if (!id) return null;

  await must(deps, compose(OLD_PROJECT, "exec", "-T", "redis", "redis-cli", "SAVE"));

  const path = join(deps.tempDir(), "dump.rdb");
  const copied = await deps.shell(["docker", "cp", `${id}:/data/dump.rdb`, path]);

  return copied.ok ? path : null;
}

/** Puts the saved data into the new project's Redis while it is stopped, then starts it. */
async function restoreRedis(deps: RenameDeps, path: string) {
  await must(deps, ["docker", "compose", "up", "-d", "redis"]);
  await must(deps, ["docker", "compose", "stop", "redis"]);

  const id = await containerId(deps, NEW_PROJECT, "redis");

  await must(deps, ["docker", "cp", path, `${id}:/data/dump.rdb`]);
  await must(deps, ["docker", "compose", "start", "redis"]);
  deps.log("infra:rename: moved Redis data to the comp project");
}

export async function renameInfra(deps: RenameDeps) {
  const old = await containerId(deps, OLD_PROJECT, "postgres");
  let dump: string | null = null;

  if (old) {
    await deps.shell(compose(OLD_PROJECT, "stop", "electric"));
    await must(deps, compose(OLD_PROJECT, "start", "postgres", "redis"));
    await waitForPostgres(deps, OLD_PROJECT);
    dump = await saveRedis(deps);
    await renameDatabase(deps, OLD_PROJECT);
    // Removes the containers and the network; the named volumes stay.
    await must(deps, compose(OLD_PROJECT, "down"));
    deps.log(`infra:rename: removed the ${OLD_PROJECT} containers`);
  } else {
    await must(deps, ["docker", "compose", "up", "-d", "postgres"]);
    await waitForPostgres(deps, NEW_PROJECT);
    await renameDatabase(deps, NEW_PROJECT);
  }

  if (dump) await restoreRedis(deps, dump);

  await must(deps, ["docker", "compose", "up", "-d", "--wait"]);
  deps.log(`infra:rename: the ${NEW_PROJECT} project is up`);
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const temp: string[] = [];

  try {
    await renameInfra({
      shell: async (command) => {
        const child = Bun.spawn(command, { cwd: root, stdout: "pipe", stderr: "inherit" });
        const stdout = await new Response(child.stdout).text();

        return { ok: (await child.exited) === 0, stdout };
      },
      sleep: (ms) => Bun.sleep(ms),
      log: (line) => console.log(line),
      tempDir: () => {
        const dir = mkdtempSync(join(tmpdir(), "comp-redis-"));

        temp.push(dir);

        return dir;
      },
    });

    const env = setupEnv(root, RENAME_ENV_FILES);

    for (const entry of env.upgraded) console.log(`infra:rename: updated ${entry}`);

    console.log("infra:rename: done. Next: bun run rename:redis, then bun run rename:storage.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    for (const dir of temp) rmSync(dir, { recursive: true, force: true });
  }
}
