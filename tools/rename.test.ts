import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The internal rename (spec 4.1, ADR 0053): no `crm` name is left in `apps`, `packages` or
 * `tools` outside the "Names that stay" table. `CRM` as a word in prose and the SCF's supply
 * chain terms (`scrm`, `C-SCRM`) are not names; `com_` and comp-neo hold no `crm`.
 */

const root = resolve(import.meta.dir, "..");

/** A `crm` or `Crm` name, not part of `scrm`/`Scrm`. */
const CRM_NAME = /(?<![sS])(?:crm|Crm)/;

/** Names that stay (spec 4.1), by what the line holds. */
const STAYING_NAMES = [
  // Customer sites call the tracking globals, and visitor browsers keep the key.
  /window\.crm\b/g,
  /\bcrm_vid\b/g,
  // The update feed is the GitHub repo.
  /carhartlewis\/crm\b/g,
];

/**
 * Files that must name the old values: the rename's own steps (4.1 steps 2 to 5) and their tests,
 * and the Supermemory namespace prefix, which every stored memory keys on.
 */
const STAYING_FILES = [
  /^packages\/core\/migrations\/app\/\d{8}T\d{4}_rename_comp\//,
  /^apps\/api\/scripts\/rename-(?:redis|storage|data)(?:\.test|\.integration\.test)?\.ts$/,
  /^tools\/infra-rename\//,
  /^packages\/memory\/src\/(?:namespace|memory\.test)\.ts$/,
  // The SCF and STRM workbooks keep their publisher's file names.
  /^packages\/compliance\/sources\/manifest\.json$/,
  /^tools\/rename\.test\.ts$/,
];

const BINARY = /\.(?:png|jpe?g|gif|webp|ico|icns|xlsx|pdf|woff2?|ttf|node|dylib|zip|gz)$/i;

function sourceFiles() {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard", "apps", "packages", "tools"],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );

  if (!listed.success) throw new Error(listed.stderr.toString());

  return listed.stdout
    .toString()
    .split("\n")
    .filter((path) => path !== "" && !BINARY.test(path));
}

/** Every `crm` name in the text that is not one that stays, as `path:line: text`. */
export function crmNames(path: string, text: string) {
  if (STAYING_FILES.some((pattern) => pattern.test(path))) return [];

  return text.split("\n").flatMap((line, index) => {
    const rest = STAYING_NAMES.reduce((current, name) => current.replace(name, ""), line);

    return CRM_NAME.test(rest) ? [`${path}:${index + 1}: ${line.trim()}`] : [];
  });
}

describe("the comp rename", () => {
  test("finds a crm name, and leaves the names that stay and SCF terms alone", () => {
    expect(crmNames("apps/web/src/a.ts", 'const key = "crm:pinned";')).toHaveLength(1);
    expect(crmNames("apps/web/src/a.ts", "export class CrmError {}")).toHaveLength(1);
    expect(crmNames("apps/web/src/a.ts", "window.crm.identify(email); // crm_vid")).toEqual([]);
    expect(crmNames("apps/web/src/a.ts", "scrmTiers, C-SCRM, the CRM's records")).toEqual([]);
    expect(crmNames("tools/infra-rename/infra-rename.ts", 'const OLD = "crm";')).toEqual([]);
  });

  test("no crm name is left in apps, packages or tools", () => {
    const found = sourceFiles().flatMap((path) => {
      let text: string;

      try {
        text = readFileSync(resolve(root, path), "utf8");
      } catch {
        // Listed but deleted in the working tree.
        return [];
      }

      return crmNames(path, text);
    });

    expect(found).toEqual([]);
  });
});
