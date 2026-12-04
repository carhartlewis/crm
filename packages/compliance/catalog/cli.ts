/**
 * The catalog importer (spec 6.2).
 *
 *   bun run catalog:generate   reads the sources, validates, writes `catalog/out` and the lock
 *   bun run catalog:check      the same, but fails when the lock differs from the committed one
 *   bun run catalog:load [--release <id>]
 *                              also publishes the release into the local database
 *
 * Loading refuses a non-local database host unless ALLOW_REMOTE_MIGRATE=1, as `db:migrate` does.
 */
import { createDb } from "@comp/core/db";
import { config } from "dotenv";
import { Cause, Effect, Exit, Schema } from "effect";
import { Pool } from "pg";
import { computeManifest, manifestProblems, manifestSha256, readManifest } from "../src/sources.ts";
import { expectedFor } from "./expected.ts";
import { formatLock, IMPORTER_VERSION, LOCK_FILE, lockOf, readLock, writeOutput } from "./lock.ts";
import { publishRelease } from "./publish.ts";
import { buildRelease, validateRelease } from "./release.ts";
import { countsOf } from "./rows.ts";

/** The release `catalog:load` publishes when no `--release` is given. */
export const CURRENT_RELEASE = "scf-2026.3-strm-2026.3-r3";

class CatalogError extends Schema.TaggedError<CatalogError>()("CatalogError", {
  message: Schema.String,
}) {}

/** A failed read, build, write or publish; its cause holds the message that names the file. */
class CatalogStepError extends Schema.TaggedError<CatalogStepError>()("CatalogStepError", {
  cause: Schema.Defect(),
}) {}

const step = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new CatalogStepError({ cause }) });

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** The database URL, refused for a remote host unless ALLOW_REMOTE_MIGRATE=1. */
export function databaseUrl(env: Readonly<Record<string, string | undefined>>) {
  const url = env["DATABASE_URL"];

  if (!url || !URL.canParse(url)) {
    return Effect.fail(new CatalogError({ message: "DATABASE_URL is missing or invalid" }));
  }

  const host = new URL(url).hostname;

  if (!LOCAL_HOSTS.has(host) && env["ALLOW_REMOTE_MIGRATE"] !== "1") {
    return Effect.fail(
      new CatalogError({
        message: `refusing to load into non-local database host "${host}". Set ALLOW_REMOTE_MIGRATE=1 to override.`,
      }),
    );
  }

  return Effect.succeed(url);
}

const generate = Effect.fn("catalog.generate")(function* (mode: "write" | "check") {
  const manifest = yield* step(() => readManifest());
  const actual = yield* step(() => computeManifest());
  const changed = manifestProblems(manifest, actual);

  if (changed.length > 0) {
    return yield* new CatalogError({
      message: `sources differ from sources/manifest.json (run bun run sources:manifest):\n${changed.join("\n")}`,
    });
  }

  const started = performance.now();
  const release = yield* step(() => buildRelease(manifest));
  const problems = validateRelease(release, expectedFor(release.scfVersion, release.strmVersion));

  if (problems.length > 0) {
    return yield* new CatalogError({
      message: `the release is not valid:\n${problems.join("\n")}`,
    });
  }

  const sha = manifestSha256(manifest);
  const lock = lockOf(release, sha);

  yield* step(() => writeOutput(release));

  if (mode === "check") {
    const committed = yield* step(() => readLock());

    if (!committed || formatLock(committed) !== formatLock(lock)) {
      return yield* new CatalogError({
        message: "the generated catalog differs from catalog/data.lock.json",
      });
    }
  } else {
    yield* step(() => Bun.write(LOCK_FILE, formatLock(lock)));
  }

  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  yield* Effect.log(
    `catalog: SCF ${release.scfVersion}, STRM ${release.strmVersion}: ${release.controls.length} controls, ${release.documents.length} focal documents, ${release.requirements.length} requirements, ${release.requirementControls.length} links (${seconds}s)`,
  );

  return { release, sha };
});

const load = Effect.fn("catalog.load")(function* (releaseId: string) {
  config({ path: [".env", "../core/.env"], quiet: true });

  const url = yield* databaseUrl(process.env);
  const { release, sha } = yield* generate("check");
  const pool = new Pool({ connectionString: url });
  const started = performance.now();

  const published = yield* step(() =>
    publishRelease(createDb(pool), release, {
      releaseId,
      manifestSha256: sha,
      importerVersion: IMPORTER_VERSION,
    }),
  ).pipe(Effect.ensuring(Effect.promise(() => pool.end())));

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const rows = Object.values(countsOf(release)).reduce((sum, count) => sum + count, 0);

  yield* Effect.log(
    published.written
      ? `catalog: published ${releaseId}, ${rows} rows (${seconds}s)`
      : `catalog: ${releaseId} is already published; counts verified (${seconds}s)`,
  );
});

function releaseArgument(args: readonly string[]) {
  const index = args.indexOf("--release");

  return index === -1 ? CURRENT_RELEASE : (args[index + 1] ?? "");
}

if (import.meta.main) {
  const [command = "", ...rest] = process.argv.slice(2);

  const program =
    command === "generate"
      ? generate("write")
      : command === "check"
        ? generate("check")
        : command === "load"
          ? load(releaseArgument(rest))
          : Effect.fail(new CatalogError({ message: `unknown command "${command}"` }));

  const exit = await Effect.runPromiseExit(program);

  if (Exit.isFailure(exit)) {
    for (const error of Cause.prettyErrors(exit.cause)) console.error(`catalog: ${error.message}`);

    process.exit(1);
  }
}
