import { describe, expect, test } from "bun:test";
import {
  computeManifest,
  manifestProblems,
  manifestSha256,
  readManifest,
  type SourcesManifest,
} from "./sources.ts";

const sample: SourcesManifest = {
  scfVersion: "2026.3",
  strmVersion: "2026.3",
  files: [
    { file: "scf/2026.3/scf-2026-3.xlsx", sha256: "a".repeat(64) },
    { file: "strm/2026.3/scf-strm-emea-eu-gdpr-2016.xlsx", sha256: "b".repeat(64) },
  ],
};

describe("sources manifest", () => {
  test("the committed manifest matches the files", async () => {
    const committed = await readManifest();

    expect(manifestProblems(committed, await computeManifest())).toEqual([]);
    expect(committed.files.filter((entry) => entry.file.startsWith("strm/"))).toHaveLength(268);
    expect(committed.files.filter((entry) => entry.file.startsWith("scf/"))).toHaveLength(1);
  });

  test("names a changed, missing or new file", () => {
    const [scf, strm] = sample.files;

    if (!scf || !strm) throw new Error("sample needs two files");

    const actual: SourcesManifest = {
      ...sample,
      files: [
        { ...scf, sha256: "c".repeat(64) },
        { file: "aicpa/tsc-2017.json", sha256: "d".repeat(64) },
      ],
    };

    expect(manifestProblems(sample, actual)).toEqual([
      "scf/2026.3/scf-2026-3.xlsx: SHA-256 changed",
      "aicpa/tsc-2017.json: not in the manifest",
      "strm/2026.3/scf-strm-emea-eu-gdpr-2016.xlsx: missing",
    ]);
  });

  test("the manifest hash changes with the file list", () => {
    const changed = { ...sample, files: sample.files.slice(0, 1) };

    expect(manifestSha256(sample)).toMatch(/^[0-9a-f]{64}$/);
    expect(manifestSha256(changed)).not.toBe(manifestSha256(sample));
  });
});
