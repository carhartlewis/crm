import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupEnv } from "../setup-env/setup-env";
import { RENAME_ENV_FILES, renameInfra, type Shell } from "./infra-rename";

/** Docker as the rename sees it: projects with containers, and one Postgres's databases. */
function fakeDocker(state: { projects: string[]; databases: string[] }) {
  const commands: string[] = [];

  const shell: Shell = async (command) => {
    const line = command.join(" ");

    commands.push(line);

    const project = command[3] ?? "comp";
    const sql = command.at(-1) ?? "";

    if (line.includes(" ps -a -q ")) {
      return { ok: true, stdout: state.projects.includes(project) ? `${project}-id\n` : "" };
    }

    if (sql === "SELECT datname FROM pg_database") {
      return { ok: true, stdout: `postgres\n${state.databases.join("\n")}\n` };
    }

    if (sql.startsWith("ALTER DATABASE crm RENAME TO comp")) {
      state.databases = state.databases.map((name) => (name === "crm" ? "comp" : name));
    }

    if (line === "docker compose -p crm down")
      state.projects = state.projects.filter((p) => p !== "crm");

    if (line.startsWith("docker compose up"))
      state.projects = [...new Set([...state.projects, "comp"])];

    return { ok: true, stdout: "" };
  };

  return { shell, commands };
}

const deps = (shell: Shell) => ({
  shell,
  sleep: async () => {},
  log: () => {},
  tempDir: () => "/tmp/comp-redis-test",
});

describe("infra:rename", () => {
  test("renames the database in the crm project, moves Redis and starts comp", async () => {
    const state = { projects: ["crm"], databases: ["crm"] };
    const docker = fakeDocker(state);

    await renameInfra(deps(docker.shell));

    expect(state).toEqual({ projects: ["comp"], databases: ["comp"] });
    expect(
      docker.commands.filter((line) => !line.includes(" ps ") && !line.includes("pg_isready")),
    ).toEqual([
      "docker compose -p crm stop electric",
      "docker compose -p crm start postgres redis",
      "docker compose -p crm exec -T redis redis-cli SAVE",
      "docker cp crm-id:/data/dump.rdb /tmp/comp-redis-test/dump.rdb",
      "docker compose -p crm exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -Atc SELECT datname FROM pg_database",
      "docker compose -p crm exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -Atc SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'crm' AND pid <> pg_backend_pid()",
      "docker compose -p crm exec -T postgres psql -U postgres -d postgres -v ON_ERROR_STOP=1 -Atc ALTER DATABASE crm RENAME TO comp",
      "docker compose -p crm down",
      "docker compose up -d redis",
      "docker compose stop redis",
      "docker cp /tmp/comp-redis-test/dump.rdb comp-id:/data/dump.rdb",
      "docker compose start redis",
      "docker compose up -d --wait",
    ]);
  });

  test("a second run renames nothing and drops nothing", async () => {
    const state = { projects: ["comp"], databases: ["comp"] };
    const docker = fakeDocker(state);

    await renameInfra(deps(docker.shell));

    expect(state).toEqual({ projects: ["comp"], databases: ["comp"] });
    expect(docker.commands.some((line) => /ALTER|DROP|down|SAVE/.test(line))).toBe(false);
  });

  test("refuses when both databases exist", async () => {
    const docker = fakeDocker({ projects: ["crm"], databases: ["crm", "comp"] });

    await expect(renameInfra(deps(docker.shell))).rejects.toThrow(
      "both databases crm and comp exist",
    );
  });

  test("points each .env at the new names, only where it holds the old local default", () => {
    const root = mkdtempSync(join(tmpdir(), "comp-env-"));

    for (const dir of ["packages/core", "apps/api"]) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, ".env.example"), "");
    }

    writeFileSync(
      join(root, "packages/core/.env"),
      'DATABASE_URL="postgresql://postgres:postgres@localhost:55432/crm"\n',
    );
    writeFileSync(
      join(root, "apps/api/.env"),
      [
        'DATABASE_URL="postgresql://postgres:postgres@db.example.com:5432/crm"',
        'ELECTRIC_SECRET="crm-local-electric-secret-change-me"',
        '# S3_BUCKET="crm"',
        "",
      ].join("\n"),
    );

    setupEnv(root, RENAME_ENV_FILES);

    expect(readFileSync(join(root, "packages/core/.env"), "utf8")).toBe(
      'DATABASE_URL="postgresql://postgres:postgres@localhost:55432/comp"\n',
    );
    expect(readFileSync(join(root, "apps/api/.env"), "utf8")).toBe(
      [
        'DATABASE_URL="postgresql://postgres:postgres@db.example.com:5432/crm"',
        'ELECTRIC_SECRET="comp-local-electric-secret-change-me"',
        '# S3_BUCKET="crm"',
        "",
      ].join("\n"),
    );
  });
});
