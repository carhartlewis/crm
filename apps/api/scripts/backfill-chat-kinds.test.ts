import { describe, expect, test } from "bun:test";
import type { ChatKind } from "@comp/core/chat";
import { Effect, Option } from "effect";
import { type BackfillChat, backfillChatKinds, type BackfillParts } from "./backfill-chat-kinds.ts";

const chat = (id: string): BackfillChat => ({
  id,
  sessionId: `ses_${id}`,
  workspaceId: "ws_1",
  userId: "user_1",
  name: "Ada",
  email: "ada@example.com",
});

const ran = (callId: string, name: string) => [
  { type: "call.requested", data: { callId, capability: { kind: "tool", name } } },
  { type: "call.settled", data: { callId, outcome: "completed" } },
];

/** Sessions by chat id (missing: eve no longer has it), and the kinds the store holds. */
function fakeParts(sessions: Record<string, readonly unknown[]>, kinds: Map<string, ChatKind>) {
  const order: ChatKind[] = ["chat", "research", "preview", "browser", "evidence"];
  const raised: string[] = [];

  const parts: BackfillParts = {
    raiseCaptured: Effect.succeed(2),
    chats: Effect.succeed([...kinds.keys()].map(chat)),
    readEvents: (target) => Effect.succeed(Option.fromNullishOr(sessions[target.id])),
    raiseKind: (id, kind) =>
      Effect.sync(() => {
        if (order.indexOf(kinds.get(id) ?? "chat") >= order.indexOf(kind)) return false;

        kinds.set(id, kind);
        raised.push(`${id} ${kind}`);

        return true;
      }),
  };

  return { parts, raised };
}

describe("backfill:chat-kinds", () => {
  test("raises each chat from the tools its session ran, and counts what it did", async () => {
    const kinds = new Map<string, ChatKind>([
      ["cht_a", "chat"],
      ["cht_b", "chat"],
      ["cht_c", "research"],
      ["cht_gone", "chat"],
    ]);

    const { parts, raised } = fakeParts(
      {
        cht_a: [...ran("c1", "web_search"), ...ran("c2", "browser")],
        cht_b: ran("c1", "bash"),
        cht_c: ran("c1", "web_fetch"),
      },
      kinds,
    );

    const result = await Effect.runPromise(backfillChatKinds(parts));

    expect(raised).toEqual(["cht_a browser"]);
    expect(result).toEqual({ evidence: 2, read: 3, raised: 1, unread: 1 });
    expect(kinds.get("cht_c")).toBe("research");
  });

  test("a second run changes nothing", async () => {
    const kinds = new Map<string, ChatKind>([["cht_a", "chat"]]);
    const { parts } = fakeParts({ cht_a: ran("c1", "publish_artifact") }, kinds);

    await Effect.runPromise(backfillChatKinds(parts));
    const again = await Effect.runPromise(backfillChatKinds(parts));

    expect(again.raised).toBe(0);
    expect(kinds.get("cht_a")).toBe("preview");
  });
});
