/**
 * Writes `sources/manifest.json` from the files under `sources/` (spec 6.1). Run it after a
 * source file is added or replaced: `bun run sources:manifest`.
 */
import { computeManifest, formatManifest, MANIFEST_FILE, SOURCES_DIR } from "../src/sources.ts";

const manifest = await computeManifest();

await Bun.write(new URL(MANIFEST_FILE, SOURCES_DIR), formatManifest(manifest));

console.log(`sources: ${manifest.files.length} files in ${MANIFEST_FILE}`);
