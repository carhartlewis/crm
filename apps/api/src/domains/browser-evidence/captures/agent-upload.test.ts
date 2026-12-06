import { describe, expect, test } from "bun:test";
import type { CaptureFacts } from "@comp/core/evidence-capture";
import { Effect } from "effect";
import type { CaptureInput } from "../contracts.ts";
import { agentUpload } from "./agent-upload.ts";

const facts: CaptureFacts = {
  url: "https://admin.google.com/ac/users",
  title: "Users",
  capturedAt: "2026-12-04T09:59:58.000Z",
  fullPage: true,
  viewport: { width: 1280, height: 800, deviceScale: 2 },
  userAgent: "Chrome",
  textSha256: null,
};

function setup(members: readonly string[]) {
  const created: CaptureInput[] = [];

  const upload = agentUpload({
    isMember: (workspaceId, userId) => Effect.succeed(members.includes(`${workspaceId}:${userId}`)),
    create: (input) =>
      Effect.sync(() => {
        created.push(input);

        return {
          id: "cap_1",
          sha256: "a".repeat(64),
          stampedSha256: "b".repeat(64),
          capturedAt: input.facts.capturedAt,
          receivedAt: "2026-12-04T10:00:00.000Z",
          timestamped: false,
        };
      }),
  });

  return { upload, created };
}

const input = {
  evidenceId: "evd_1",
  originId: "cht_1",
  png: Uint8Array.from([1, 2, 3]),
  facts,
};

describe("the agent's capture upload (ADR 0058)", () => {
  test("stores a chat capture by the token's member, in the token's workspace", async () => {
    const { upload, created } = setup(["ws_1:user_1"]);

    const capture = await Effect.runPromise(
      upload({ userId: "user_1", workspaceId: "ws_1" }, input),
    );

    expect(capture.id).toBe("cap_1");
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

  test("refuses a caller who is no longer a member, and stores nothing", async () => {
    const { upload, created } = setup([]);

    const refused = await Effect.runPromise(
      Effect.flip(upload({ userId: "user_1", workspaceId: "ws_1" }, input)),
    );

    expect(refused).toMatchObject({
      _tag: "NotWorkspaceMember",
      message: "You are not a member of this workspace.",
    });
    expect(created).toEqual([]);
  });
});
