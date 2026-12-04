import type { CaptureFacts } from "@comp/core/evidence-capture";
import { describe, expect, test } from "bun:test";
import type { CaptureInput } from "../services/browser-evidence/contracts.ts";
import { CaptureRefused } from "../services/browser-evidence/contracts.ts";
import { type CaptureUploadDeps, handleCaptureUpload } from "./evidence-capture-routes.ts";

const facts: CaptureFacts = {
  url: "https://admin.google.com/ac/users",
  title: "Users",
  capturedAt: "2026-12-04T09:59:58.000Z",
  fullPage: true,
  viewport: { width: 1280, height: 800, deviceScale: 2 },
  userAgent: "Chrome",
  textSha256: null,
};

const principal = { userId: "user_1", workspaceId: "ws_1" };

/** What the tests send: some fields left out or wrong on purpose. */
interface UploadAttempt {
  readonly evidence_id?: string;
  readonly origin_id?: string;
  readonly png?: string;
  readonly facts?: CaptureFacts;
}

function setup(options: { member?: boolean; refuse?: string; crash?: boolean } = {}) {
  const created: CaptureInput[] = [];
  const logs: string[] = [];

  const deps: CaptureUploadDeps = {
    captures: {
      create: async (input) => {
        if (options.refuse) throw new CaptureRefused(options.refuse);

        if (options.crash) throw new Error("storage down");

        created.push(input);

        return {
          id: "cap_1",
          sha256: "a".repeat(64),
          stampedSha256: "b".repeat(64),
          capturedAt: input.facts.capturedAt,
          receivedAt: "2026-12-04T10:00:00.000Z",
          timestamped: true,
        };
      },
    },
    isMember: async () => options.member ?? true,
    log: (message) => logs.push(message),
  };

  const send = (body: UploadAttempt) =>
    handleCaptureUpload(
      deps,
      new Request("http://api.test/api/agent/evidence/captures", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      principal,
    );

  return { created, logs, send };
}

describe("POST /api/agent/evidence/captures", () => {
  test("stores the bytes for the token's member and workspace, as a chat capture", async () => {
    const { created, send } = setup();

    const response = await send({
      evidence_id: "evd_1",
      origin_id: "cht_1",
      png: Uint8Array.from([1, 2, 3]).toBase64(),
      facts,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "cap_1",
      sha256: "a".repeat(64),
      captured_at: "2026-12-04T09:59:58.000Z",
      received_at: "2026-12-04T10:00:00.000Z",
      timestamped: true,
    });
    expect(created).toEqual([
      {
        workspaceId: "ws_1",
        evidenceId: "evd_1",
        actor: { kind: "chat", userId: "user_1", originId: "cht_1" },
        png: Uint8Array.from([1, 2, 3]),
        facts,
      },
    ]);
  });

  test("refuses a body without facts or with bad facts", async () => {
    const { send } = setup();

    expect((await send({ png: "AAAA" })).status).toBe(400);
    expect((await send({ png: "AAAA", facts: { ...facts, capturedAt: "yesterday" } })).status).toBe(
      400,
    );
  });

  test("refuses a caller who is no longer a member", async () => {
    const { created, send } = setup({ member: false });

    expect((await send({ png: "AAAA", facts })).status).toBe(403);
    expect(created).toEqual([]);
  });

  test("says why the store refused, and hides a crash", async () => {
    const refused = await setup({ refuse: "A capture is a PNG image." }).send({
      png: "AAAA",
      facts,
    });

    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ message: "A capture is a PNG image." });

    const broken = setup({ crash: true });
    const crashed = await broken.send({ png: "AAAA", facts });

    expect(crashed.status).toBe(500);
    expect(broken.logs).toEqual(["evidence captures: an upload failed"]);
  });
});
