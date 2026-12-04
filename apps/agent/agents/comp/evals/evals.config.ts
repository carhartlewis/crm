import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defineEvalConfig } from "eve/evals";
import { EVAL_CONNECTED_WORKSPACE_ID, EVAL_USER_ID, EVAL_WORKSPACE_ID } from "./evidence/shared.ts";

/*
 * The evidence evals (`COMP_EVAL_EVIDENCE=1`) stub Comp AI's tools, but eve still lists the
 * `connections` gateway's tools first, and the local API serves them only to a member of the
 * workspace. Setup runs the API's eval fixtures (`apps/api/scripts/eval-fixtures.ts`) in the local
 * `turbo dev` database: one member in two workspaces, one without connections and one with a
 * Google Workspace connection, so evals that run at the same time don't share a connection.
 * Teardown removes them.
 */

/** `apps/api`, from where `eve eval` runs (eve compiles this file elsewhere). */
function apiDir() {
  for (let dir = process.cwd(); dir !== dirname(dir); dir = dirname(dir)) {
    const candidate = join(dir, "apps", "api");

    if (existsSync(join(candidate, "scripts", "eval-fixtures.ts"))) return candidate;
  }

  throw new Error("Run the evidence evals from inside the repository.");
}

/** Bun, which `eve eval`'s Node process may not have on its PATH. */
function bunBinary() {
  const installed = join(process.env["BUN_INSTALL"] ?? join(homedir(), ".bun"), "bin", "bun");

  return existsSync(installed) ? installed : "bun";
}

function fixtures(...args: string[]) {
  execFileSync(bunBinary(), ["scripts/eval-fixtures.ts", ...args], {
    cwd: apiDir(),
    stdio: "inherit",
  });
}

export default defineEvalConfig({
  async setup() {
    const seeded = process.env["COMP_EVAL_EVIDENCE"] === "1";

    if (seeded) {
      fixtures("seed", EVAL_USER_ID, EVAL_WORKSPACE_ID);
      fixtures("seed", EVAL_USER_ID, EVAL_CONNECTED_WORKSPACE_ID, "--google");
    }

    return { seeded };
  },
  async teardown(context) {
    if (!context?.seeded) return;

    fixtures("drop", EVAL_USER_ID, EVAL_WORKSPACE_ID);
    fixtures("drop", EVAL_USER_ID, EVAL_CONNECTED_WORKSPACE_ID);
  },
});
