import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import { canonicalJson, type CaptureFacts } from "@comp/core/evidence-capture";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Layer, Logger, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { unzipSync } from "fflate";
import { Pool } from "pg";
import { ComplianceKit } from "../../compliance/compliance-kit.ts";
import type { ComplianceDeps } from "../../compliance/context-pg.ts";
import { sha256Hex } from "../../compliance/files.ts";
import { createMemoryComplianceFiles } from "../../compliance/files-adapter.ts";
import { dropFixtures, seedWorkspace } from "../../compliance/fixtures-pg.ts";
import { Evidence } from "../../evidence/evidence.ts";
import { EvidenceStore } from "../../evidence/evidence-store.ts";
import { CaptureRefused } from "../errors.ts";
import { captureKey } from "./capture-files.ts";
import { EvidenceCaptures } from "./evidence-captures.ts";
import { EvidenceCapturesStore } from "./evidence-captures-store.ts";
import { solidPng } from "./png-fixture.ts";
import { fakeTimestampResponse } from "./rfc3161-fixtures.ts";
import {
  type TimestampClient,
  timestampAuthority,
  TimestampAuthorityPort,
} from "./timestamp-adapter.ts";

/**
 * Evidence captures on local Postgres (ADR 0058): the API hashes, stamps, keeps and timestamps a
 * capture, members verify and export it, and a proof attaches it. It runs only when the database
 * has the capture table; otherwise it skips.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.evidence_capture') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no capture table");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();
const infraDb = infra ? createDb(infra) : null;

const facts = (overrides: Partial<CaptureFacts> = {}): CaptureFacts => ({
  url: "https://admin.google.com/ac/users",
  title: "Users - Admin Console",
  capturedAt: "2026-12-04T09:59:58.000Z",
  fullPage: true,
  viewport: { width: 1280, height: 800, deviceScale: 2 },
  userAgent: "Mozilla/5.0 Chrome/141",
  textSha256: "a".repeat(64),
  ...overrides,
});

describe.skipIf(!infra)("evidence captures on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null.
  const pool = infra as Pool;
  // SAFETY: as above.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_capture_${run}`;
  const otherWorkspaceId = `ws_capture_other_${run}`;

  const owner = {
    userId: `user_cap_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `olive-cap-${run}@fixture.example`,
  };

  const outsider = {
    userId: `user_out_${run}`,
    role: "owner" as const,
    name: "Oscar",
    email: `oscar-${run}@fixture.example`,
  };

  const asOwner = { userId: owner.userId, activeWorkspaceId: workspaceId };
  const asOutsider = { userId: outsider.userId, activeWorkspaceId: workspaceId };

  const evidenceId = createId(ID_PREFIXES.evidence);
  const otherEvidenceId = createId(ID_PREFIXES.evidence);
  const files = createMemoryComplianceFiles();
  const logs: string[] = [];
  let tsaUp = true;

  const tsa: TimestampClient = {
    url: "https://tsa.test/tsr",
    stamp: async (digest) =>
      tsaUp ? { ok: true, response: fakeTimestampResponse(digest) } : { ok: false, reason: "down" },
  };

  const deps: ComplianceDeps = {
    db,
    hub: { record: async () => {}, wake: () => {} },
    files,
    now: () => new Date("2026-12-04T10:00:00.000Z"),
    newId: (prefix) => createId(prefix),
  };

  /** The services over the test database, on a test clock at the receive time. */
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(EvidenceCaptures.layer, Evidence.layer).pipe(
      Layer.provide(
        Layer.mergeAll(
          EvidenceCapturesStore.layer,
          EvidenceStore.layer,
          Layer.succeed(TimestampAuthorityPort, { authority: timestampAuthority(tsa) }),
        ),
      ),
      Layer.provide(Layer.succeed(ComplianceKit, deps)),
      Layer.provideMerge(TestClock.layer()),
      Layer.provideMerge(
        Logger.layer([
          Logger.make(({ message }) => {
            const [first] = Array.isArray(message) ? message : [message];

            logs.push(String(first));
          }),
        ]),
      ),
    ),
  );

  const ok = <A, E>(effect: Effect.Effect<A, E, EvidenceCaptures | Evidence>) =>
    runtime.runPromise(effect);

  const fails = <A, E>(effect: Effect.Effect<A, E, EvidenceCaptures | Evidence>) =>
    runtime.runPromise(Effect.flip(effect));

  const captures = {
    create: (input: Parameters<EvidenceCaptures["Service"]["create"]>[0]) =>
      ok(Effect.flatMap(EvidenceCaptures, (service) => service.create(input))),
    isMember: (workspace: string, userId: string) =>
      ok(Effect.flatMap(EvidenceCaptures, (service) => service.isMember(workspace, userId))),
    get: (actor: typeof asOwner, id: string) =>
      Effect.flatMap(EvidenceCaptures, (service) => service.get(actor, id)),
    verify: (actor: typeof asOwner, id: string) =>
      Effect.flatMap(EvidenceCaptures, (service) => service.verify(actor, id)),
    exportZip: (actor: typeof asOwner, id: string) =>
      Effect.flatMap(EvidenceCaptures, (service) => service.exportZip(actor, id)),
  };

  const evidence = {
    addProof: (...args: Parameters<Evidence["Service"]["addProof"]>) =>
      Effect.flatMap(Evidence, (service) => service.addProof(...args)),
    proofFile: (...args: Parameters<Evidence["Service"]["proofFile"]>) =>
      Effect.flatMap(Evidence, (service) => service.proofFile(...args)),
  };

  beforeAll(async () => {
    await runtime.runPromise(TestClock.setTime(Date.parse("2026-12-04T10:00:00.000Z")));
    await seedWorkspace(pool, workspaceId, [owner]);
    await seedWorkspace(pool, otherWorkspaceId, [outsider]);

    for (const [id, code] of [
      [evidenceId, "E-IAC-01"],
      [otherEvidenceId, "E-IAC-02"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- two fixture rows.
      await pool.query(
        `INSERT INTO evidence (id, workspace_id, code, name, frequency) VALUES ($1, $2, $3, 'User list', 'quarterly')`,
        [id, workspaceId, code],
      );
    }
  });

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId, otherWorkspaceId],
      releaseId: "none",
      userIds: [owner.userId, outsider.userId],
    });
    await runtime.dispose();
    await pool.end();
  });

  const capture = (
    overrides: { evidenceId?: string | null; png?: Uint8Array; facts?: CaptureFacts } = {},
  ) =>
    captures.create({
      workspaceId,
      evidenceId: overrides.evidenceId === undefined ? evidenceId : overrides.evidenceId,
      actor: { kind: "chat", userId: owner.userId, originId: "cht_test" },
      png: overrides.png ?? solidPng(320, 2400),
      facts: overrides.facts ?? facts(),
    });

  test("stores the original unchanged, a stamped PDF, a manifest and a timestamp", async () => {
    const png = solidPng(320, 2400);
    const created = await capture({ png });

    expect(created.sha256).toBe(sha256Hex(png));
    expect(created.receivedAt).toBe("2026-12-04T10:00:00.000Z");
    expect(created.timestamped).toBe(true);

    const original = await files.read(captureKey(workspaceId, created.id, "original"));
    const stamped = await files.read(captureKey(workspaceId, created.id, "stamped"));
    const manifestFile = await files.read(captureKey(workspaceId, created.id, "manifest"));

    expect(original?.bytes).toEqual(png);
    expect(stamped && sha256Hex(stamped.bytes)).toBe(created.stampedSha256);
    expect(new TextDecoder().decode(stamped?.bytes.subarray(0, 5))).toBe("%PDF-");

    const manifest = JSON.parse(new TextDecoder().decode(manifestFile?.bytes));

    expect(manifest).toMatchObject({
      version: 1,
      id: created.id,
      workspaceId,
      evidenceId,
      actor: { kind: "chat", userId: owner.userId, originId: "cht_test" },
      receivedAt: "2026-12-04T10:00:00.000Z",
      sha256: { original: created.sha256, stamped: created.stampedSha256 },
    });
    expect(new TextDecoder().decode(manifestFile?.bytes)).toBe(canonicalJson(manifest));

    const detail = await ok(captures.get(asOwner, created.id));

    expect(detail).toMatchObject({
      id: created.id,
      evidence_id: evidenceId,
      origin_kind: "chat",
      url: "https://admin.google.com/ac/users",
      captured_at: "2026-12-04T09:59:58.000Z",
      timestamped: true,
      timestamp_at: "2026-12-04T12:00:00.000Z",
      tsa_url: "https://tsa.test/tsr",
    });
    expect(detail.manifest_sha256).toBe(sha256Hex(manifestFile?.bytes ?? new Uint8Array()));
  });

  test("verify passes every check, and fails the one whose file changed", async () => {
    const created = await capture();
    const verified = await ok(captures.verify(asOwner, created.id));

    expect(verified.ok).toBe(true);
    expect(verified.checks.map((check) => [check.check, check.status])).toEqual([
      ["original", "pass"],
      ["stamped", "pass"],
      ["manifest", "pass"],
      ["timestamp", "pass"],
    ]);

    await files.put(captureKey(workspaceId, created.id, "original"), {
      bytes: solidPng(320, 2400, [0, 0, 0]),
      contentType: "image/png",
    });

    const tampered = await ok(captures.verify(asOwner, created.id));

    expect(tampered.ok).toBe(false);
    expect(tampered.checks.find((check) => check.check === "original")?.status).toBe("fail");
  });

  test("without a timestamp authority the capture keeps its hashes, and verify says so", async () => {
    tsaUp = false;
    const created = await capture();
    tsaUp = true;

    expect(created.timestamped).toBe(false);
    expect(logs).toEqual(["evidence captures: no timestamp from https://tsa.test/tsr: down"]);

    const verified = await ok(captures.verify(asOwner, created.id));

    expect(verified.ok).toBe(true);
    expect(verified.checks.at(-1)).toMatchObject({ check: "timestamp", status: "missing" });
  });

  test("the audit package holds the files and a README with the checks", async () => {
    const created = await capture();
    const zip = await ok(captures.exportZip(asOwner, created.id));
    const entries = unzipSync(zip.bytes);

    expect(zip.filename).toBe(`${created.id}-audit-package.zip`);
    expect(Object.keys(entries).toSorted()).toEqual([
      "README.txt",
      "manifest.json",
      "original.png",
      "stamped.pdf",
      "timestamp.tsr",
    ]);
    expect(sha256Hex(entries["original.png"] ?? new Uint8Array())).toBe(created.sha256);

    const readme = new TextDecoder().decode(entries["README.txt"]);

    expect(readme).toContain("openssl ts -verify -data manifest.json -in timestamp.tsr");
    expect(readme).toContain(`original.png   ${created.sha256}`);
  });

  test("refuses what is not a PNG, a page without an http address, and a foreign evidence item", async () => {
    await expect(capture({ png: new TextEncoder().encode("<svg/>") })).rejects.toThrow(
      CaptureRefused,
    );
    await expect(capture({ facts: facts({ url: "file:///etc/passwd" }) })).rejects.toThrow(
      "A capture's page has an http(s) address.",
    );
    await expect(capture({ evidenceId: createId(ID_PREFIXES.evidence) })).rejects.toThrow(
      "No evidence item with that id in this workspace.",
    );
  });

  test("members of another workspace read nothing", async () => {
    const created = await capture();
    const refused = await fails(captures.get(asOutsider, created.id));

    expect(refused).toMatchObject({ _tag: "NoActiveWorkspace" });
    expect(await captures.isMember(workspaceId, outsider.userId)).toBe(false);
    expect(await captures.isMember(workspaceId, owner.userId)).toBe(true);
  });

  test("a proof attaches a capture: its stamped PDF is the proof's file, from the capture's time", async () => {
    const created = await capture();
    const proofId = createId(ID_PREFIXES.evidence_proof);

    await ok(
      evidence.addProof(
        asOwner,
        evidenceId,
        {
          id: proofId,
          summary: "Google Workspace user list",
          capture_id: created.id,
        },
        "agent",
      ),
    );

    const proof = (
      await pool.query<{ capture_id: string; file_key: string; collected_at: Date }>(
        "SELECT capture_id, file_key, collected_at FROM evidence_proof WHERE id = $1",
        [proofId],
      )
    ).rows[0];

    expect(proof?.capture_id).toBe(created.id);
    expect(proof?.file_key).toBe(captureKey(workspaceId, created.id, "stamped"));
    expect(proof?.collected_at.toISOString()).toBe("2026-12-04T09:59:58.000Z");

    const file = await ok(evidence.proofFile(asOwner, proofId));

    expect(sha256Hex(file.bytes)).toBe(created.stampedSha256);
  });

  test("a capture made for one item is not proof for another", async () => {
    const created = await capture();

    const refused = await fails(
      evidence.addProof(asOwner, otherEvidenceId, {
        id: createId(ID_PREFIXES.evidence_proof),
        summary: "Wrong item",
        capture_id: created.id,
      }),
    );

    expect(refused).toMatchObject({
      _tag: "Invalid",
      message: "This capture was made for another evidence item.",
    });

    const loose = await capture({ evidenceId: null });

    await ok(
      evidence.addProof(asOwner, otherEvidenceId, {
        id: createId(ID_PREFIXES.evidence_proof),
        summary: "A capture made without an item",
        capture_id: loose.id,
      }),
    );
  });
});
