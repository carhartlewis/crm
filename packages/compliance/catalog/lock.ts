import { mkdir } from "node:fs/promises";
import { Schema } from "effect";
import { type CatalogCounts, type CatalogRelease, countsOf } from "./rows.ts";

/**
 * The generated catalog (spec 6.2 step 3): one JSON file per table under `catalog/out/<SCF
 * version>/` (gitignored), and the committed `catalog/data.lock.json` with the counts and the
 * SHA-256 of each file. Two fresh imports of the same sources give the same lock.
 */

export const CATALOG_DIR = new URL("./", import.meta.url);
export const OUT_DIR = new URL("out/", CATALOG_DIR);
export const LOCK_FILE = new URL("data.lock.json", CATALOG_DIR);

/** Raise it when a change to the importer changes rows: such a change needs a new revision. */
export const IMPORTER_VERSION = 1;

export const DataLock = Schema.Struct({
  scfVersion: Schema.String,
  strmVersion: Schema.String,
  importerVersion: Schema.Int,
  manifestSha256: Schema.String,
  aicpa: Schema.Boolean,
  counts: Schema.Record(Schema.String, Schema.Int),
  files: Schema.Array(Schema.Struct({ file: Schema.String, sha256: Schema.String })),
});

export type DataLock = typeof DataLock.Type;

/** The output files of a release, by name, in a fixed order. */
export function outputFiles(release: CatalogRelease) {
  const tables: readonly (readonly [string, readonly object[]])[] = [
    ["domains", release.domains],
    ["controls", release.controls],
    ["control-aliases", release.aliases],
    ["assessment-objectives", release.objectives],
    ["evidence-requests", release.evidenceRequests],
    ["evidence-request-controls", release.evidenceRequestControls],
    ["risks", release.risks],
    ["control-risks", release.controlRisks],
    ["threats", release.threats],
    ["control-threats", release.controlThreats],
    ["frameworks", release.frameworks],
    ["requirements", release.requirements],
    ["requirement-controls", release.requirementControls],
  ];

  return tables.map(([name, rows]) => ({
    file: `${name}.json`,
    text: `${JSON.stringify(rows)}\n`,
  }));
}

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

export function lockOf(release: CatalogRelease, manifestSha256: string): DataLock {
  const counts: CatalogCounts = countsOf(release);

  return {
    scfVersion: release.scfVersion,
    strmVersion: release.strmVersion,
    importerVersion: IMPORTER_VERSION,
    manifestSha256,
    aicpa: release.aicpa,
    counts: { ...counts },
    files: outputFiles(release).map(({ file, text }) => ({ file, sha256: sha256(text) })),
  };
}

export function formatLock(lock: DataLock) {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** Writes the output files and returns the directory. */
export async function writeOutput(release: CatalogRelease, out: URL = OUT_DIR) {
  const dir = new URL(`${release.scfVersion}/`, out);

  await mkdir(dir, { recursive: true });

  await Promise.all(
    outputFiles(release).map(({ file, text }) => Bun.write(new URL(file, dir), text)),
  );

  return dir;
}

export async function readLock(file: URL = LOCK_FILE) {
  const handle = Bun.file(file);

  return (await handle.exists()) ? Schema.decodeUnknownSync(DataLock)(await handle.json()) : null;
}
