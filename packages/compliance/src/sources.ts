import { Schema } from "effect";

/**
 * The catalog's source files (spec 6.1): the SCF workbook, the STRM workbooks and the AICPA
 * criteria, under `packages/compliance/sources/`. `sources/manifest.json` records the SHA-256 of
 * each one, so an import knows exactly which files it read. Server-only: it reads the disk.
 */

export const SOURCES_DIR = new URL("../sources/", import.meta.url);

export const MANIFEST_FILE = "manifest.json";

export const SourceFile = Schema.Struct({
  /** The path under `sources/`, such as `strm/2026.3/scf-strm-emea-eu-gdpr-2016.xlsx`. */
  file: Schema.String,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});

export type SourceFile = typeof SourceFile.Type;

export const SourcesManifest = Schema.Struct({
  scfVersion: Schema.String,
  strmVersion: Schema.String,
  files: Schema.Array(SourceFile),
});

export type SourcesManifest = typeof SourcesManifest.Type;

/** The release versions the committed sources hold. */
export const SOURCE_VERSIONS = { scfVersion: "2026.3", strmVersion: "2026.3" } as const;

const hex = (bytes: ArrayBuffer) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** Every source file under `dir`, sorted, except the manifest itself. */
export async function listSourceFiles(dir: URL = SOURCES_DIR) {
  const glob = new Bun.Glob("**/*.{xlsx,json}");
  const files: string[] = [];

  for await (const file of glob.scan({ cwd: dir.pathname, onlyFiles: true })) {
    if (file !== MANIFEST_FILE) files.push(file);
  }

  return files.toSorted();
}

/** The manifest the files under `dir` give now. */
export async function computeManifest(dir: URL = SOURCES_DIR): Promise<SourcesManifest> {
  const files = await Promise.all(
    (await listSourceFiles(dir)).map(async (file) => ({
      file,
      sha256: hex(await Bun.file(new URL(file, dir)).arrayBuffer()),
    })),
  );

  return { ...SOURCE_VERSIONS, files };
}

/** The committed manifest, decoded. */
export async function readManifest(dir: URL = SOURCES_DIR) {
  return Schema.decodeUnknownSync(SourcesManifest)(
    await Bun.file(new URL(MANIFEST_FILE, dir)).json(),
  );
}

/** The manifest as it is written to disk: stable key order, two-space indent. */
export function formatManifest(manifest: SourcesManifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** The SHA-256 of the manifest's text, stored as `scf_release.manifest_sha256`. */
export function manifestSha256(manifest: SourcesManifest) {
  return new Bun.CryptoHasher("sha256").update(formatManifest(manifest)).digest("hex");
}

/**
 * What differs between the committed manifest and the files: a file the manifest lacks, a file
 * that is gone, or a changed hash. Empty when they match.
 */
export function manifestProblems(committed: SourcesManifest, actual: SourcesManifest) {
  const expected = new Map(committed.files.map((entry) => [entry.file, entry.sha256]));
  const found = new Map(actual.files.map((entry) => [entry.file, entry.sha256]));
  const problems: string[] = [];

  for (const [file, sha256] of found) {
    const recorded = expected.get(file);

    if (recorded === undefined) problems.push(`${file}: not in the manifest`);
    else if (recorded !== sha256) problems.push(`${file}: SHA-256 changed`);
  }

  for (const file of expected.keys()) {
    if (!found.has(file)) problems.push(`${file}: missing`);
  }

  if (committed.scfVersion !== actual.scfVersion || committed.strmVersion !== actual.strmVersion) {
    problems.push("the manifest names other SCF or STRM versions");
  }

  return problems;
}
