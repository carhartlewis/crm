import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";

/**
 * One writer per derived column (spec 5.6): only the files under `columns/` hold SQL that writes
 * a hub column, a signal, a source link, a signal proof, a hub task, a hub risk or its control
 * links, a trust claim, a trust center's `stale_at`, a score day or a policy drift. Writers and
 * the API services that need one call them as a library.
 */

const SRC = join(import.meta.dir, "../../..");
const COLUMNS = "domains/hub/writers/columns/";

const isColumns = (path: string) => path.startsWith(COLUMNS);

const CONTROL_COLUMNS =
  /\b(in_scope|state|evidence_status|evidence_due_at|open_signals|blocking_signals|accepted_until|state_changed_at)\s*=/;

const ORM_CONTROL_KEYS =
  /\b(inScope|state|evidenceStatus|evidenceDueAt|openSignals|blockingSignals|acceptedUntil|stateChangedAt)\s*:/;

/** The `SET` list of each `UPDATE <table>` in the text. */
function setClauses(text: string, table: string) {
  const pattern = new RegExp(
    `UPDATE\\s+${table}\\b(?:\\s+[a-z]\\b)?\\s+SET\\b([\\s\\S]*?)(?:\\bFROM\\b|\\bWHERE\\b|\`|$)`,
    "gi",
  );

  return [...text.matchAll(pattern)].map((match) => match[1] ?? "");
}

/** ORM calls on a model that create, change or delete rows, within one statement. */
function ormWrites(text: string, model: string) {
  const pattern = new RegExp(
    `\\.${model}\\b[^;]{0,600}?\\.(create|createAll|createCount|update|updateAll|updateAndCount|upsert|delete|deleteAll|deleteAndCount)\\(([^;]{0,800})`,
    "g",
  );

  return [...text.matchAll(pattern)].map((match) => match[2] ?? "");
}

/** Why this file writes a hub column; empty when it does not. */
export function hubWrites(text: string): string[] {
  const found: string[] = [];

  if (setClauses(text, "control").some((set) => CONTROL_COLUMNS.test(set))) {
    found.push("control hub columns");
  }

  if (setClauses(text, "evidence").some((set) => /\b(status|valid_until)\s*=/.test(set))) {
    found.push("evidence status");
  }

  for (const table of [
    "control_signal",
    "source_control_link",
    "trust_claim",
    "framework_score_day",
    "policy_drift",
  ]) {
    if (new RegExp(`(INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+${table}\\b`, "i").test(text)) {
      found.push(table);
    }
  }

  for (const model of [
    "ControlSignal",
    "SourceControlLink",
    "TrustClaim",
    "FrameworkScoreDay",
    "PolicyDrift",
  ]) {
    if (ormWrites(text, model).length > 0) found.push(model);
  }

  if (ormWrites(text, "Control").some((call) => ORM_CONTROL_KEYS.test(call))) {
    found.push("Control hub columns");
  }

  if (ormWrites(text, "Evidence").some((call) => /\b(status|validUntil)\s*:/.test(call))) {
    found.push("Evidence status");
  }

  if (setClauses(text, "trust_center").some((set) => /\bstale_at\s*=/.test(set))) {
    found.push("trust_center stale_at");
  }

  // A site's row is written from an object as often as inline: any `staleAt:` next to the model.
  if (/\.TrustCenter\b/.test(text) && /\bstaleAt\s*:/.test(text)) {
    found.push("TrustCenter staleAt");
  }

  const proofs = [...text.matchAll(/(INSERT\s+INTO|UPDATE)\s+evidence_proof\b[\s\S]*?`/gi)];

  if (proofs.some((match) => /'signal'/.test(match[0]))) found.push("signal proofs");

  if (ormWrites(text, "EvidenceProof").some((call) => /originKind:\s*["']signal["']/.test(call))) {
    found.push("signal proofs (ORM)");
  }

  const tasks = [...text.matchAll(/(INSERT\s+INTO|UPDATE)\s+task\b[\s\S]*?`/gi)];

  if (tasks.some((match) => /hub:|r\.producer/.test(match[0]))) found.push("hub tasks");

  if (ormWrites(text, "Task").some((call) => /producer:\s*["'`]hub:/.test(call))) {
    found.push("hub tasks (ORM)");
  }

  const risks = [...text.matchAll(/(INSERT\s+INTO|UPDATE)\s+risk\b[\s\S]*?`/gi)];

  if (risks.some((match) => /source_kind/.test(match[0]))) found.push("hub risks");

  if (ormWrites(text, "Risk").some((call) => /sourceKind:\s*(?!\s|["']member["'])/.test(call))) {
    found.push("hub risks (ORM)");
  }

  const riskControls = [...text.matchAll(/INSERT\s+INTO\s+risk_control\b[\s\S]*?`/gi)];

  if (riskControls.some((match) => /'hub'/.test(match[0]))) found.push("hub risk links");

  if (ormWrites(text, "RiskControl").some((call) => /source:\s*["']hub["']/.test(call))) {
    found.push("hub risk links (ORM)");
  }

  return found;
}

async function sources() {
  const entries = await readdir(SRC, { recursive: true });

  return entries.filter(
    (entry) =>
      entry.endsWith(".ts") && !entry.endsWith(".test.ts") && !entry.includes("node_modules"),
  );
}

describe("one writer per derived column (spec 5.6)", () => {
  test("only the files under columns/ write hub columns", async () => {
    const offenders: Record<string, string[]> = {};

    for (const file of await sources()) {
      const path = relative(SRC, join(SRC, file));

      if (isColumns(path)) continue;

      // oxlint-disable-next-line no-await-in-loop -- a few hundred small files.
      const found = hubWrites(await Bun.file(join(SRC, file)).text());

      if (found.length > 0) offenders[path] = found;
    }

    expect(offenders).toEqual({});
  });

  test("the files under columns/ hold the statements the check looks for", async () => {
    const files = (await sources()).filter((file) => isColumns(relative(SRC, join(SRC, file))));

    const texts = await Promise.all(files.map((file) => Bun.file(join(SRC, file)).text()));
    const found = hubWrites(texts.join("\n"));

    expect(files.length).toBeGreaterThan(0);

    expect(found).toEqual(
      expect.arrayContaining([
        "control hub columns",
        "evidence status",
        "control_signal",
        "trust_claim",
        "trust_center stale_at",
        "framework_score_day",
        "signal proofs",
        "hub tasks",
        "hub risks",
        "hub risk links",
        "PolicyDrift",
      ]),
    );
  });

  test("the check catches a write outside columns/, raw or through the ORM", () => {
    expect(hubWrites("tx.raw.sql`UPDATE control SET state = 'passing' WHERE id = ${id}`")).toEqual([
      "control hub columns",
    ]);
    expect(hubWrites("tx.raw.sql`UPDATE control SET status = ${status} WHERE id = ${id}`")).toEqual(
      [],
    );
    expect(
      hubWrites("await tx.orm.public.Control.where({ id }).update({ status, openSignals: 0 });"),
    ).toEqual(["Control hub columns"]);
    expect(hubWrites("await tx.orm.public.ControlSignal.where({ id }).delete();")).toEqual([
      "ControlSignal",
    ]);
    expect(
      hubWrites("tx.raw.sql`UPDATE trust_claim SET eligible = false WHERE id = ${id}`"),
    ).toEqual(["trust_claim"]);
    expect(
      hubWrites("await tx.orm.public.TrustClaim.where({ workspaceId, eligible: true }).all();"),
    ).toEqual([]);
    expect(
      hubWrites("await site.TrustCenter.where({ workspaceId }).update({ staleAt: null });"),
    ).toEqual(["TrustCenter staleAt"]);
    expect(
      hubWrites(
        "const published = { revision, staleAt: null };\nawait tx.orm.public.TrustCenter.where({ workspaceId }).update(published);",
      ),
    ).toEqual(["TrustCenter staleAt"]);
    expect(
      hubWrites("await tx.orm.public.TrustCenter.where({ workspaceId }).update({ revision });"),
    ).toEqual([]);
    expect(
      hubWrites("await tx.orm.public.ControlSignal.where({ workspaceId }).select('id').all();"),
    ).toEqual([]);
    expect(
      hubWrites("tx.raw.sql`INSERT INTO evidence_proof (origin_kind) VALUES ('signal')`"),
    ).toEqual(["signal proofs"]);
    expect(hubWrites("await orm.Task.create({ id, producer: `hub:tasks`, title });")).toEqual([
      "hub tasks (ORM)",
    ]);
    expect(hubWrites('await orm.Risk.create({ id, sourceKind: "control_gap", title });')).toEqual([
      "hub risks (ORM)",
    ]);
    expect(hubWrites('await orm.Risk.create({ id, sourceKind: "member", title });')).toEqual([]);
    expect(
      hubWrites('await orm.RiskControl.create({ riskId, controlId, source: "hub" });'),
    ).toEqual(["hub risk links (ORM)"]);
  });
});
