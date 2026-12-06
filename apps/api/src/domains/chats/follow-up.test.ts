import { describe, expect, test } from "bun:test";
import type { JevAnswer, JevClient } from "@comp/memory/jev";
import { Effect } from "effect";
import { jevCalls } from "./chats-jev-adapter.ts";
import { jevFollowUpJudge } from "./follow-up.ts";

const jevAnswering = (answer: JevAnswer | Error): JevClient => ({
  decide: async () => {
    if (answer instanceof Error) throw answer;

    return { model: "fake", answers: { handling: answer } };
  },
});

const input = { task: "Research our customers' news", message: "Also add Mercury" };

describe("the follow-up judge", () => {
  test("queues a separate request Jev is sure can wait", async () => {
    const judge = jevFollowUpJudge(
      jevCalls(jevAnswering({ type: "choice", choice: "queue", probability: 0.8 })),
    );

    expect(await Effect.runPromise(judge(input))).toBe("queue");
  });

  test("steers a correction, an unsure answer, and when Jev fails", async () => {
    const steer = jevFollowUpJudge(
      jevCalls(jevAnswering({ type: "choice", choice: "steer", probability: 0.9 })),
    );

    const unsure = jevFollowUpJudge(
      jevCalls(jevAnswering({ type: "choice", choice: "queue", probability: 0.5 })),
    );

    const down = jevFollowUpJudge(jevCalls(jevAnswering(new Error("gateway down"))));

    expect(await Effect.runPromise(steer(input))).toBe("steer");
    expect(await Effect.runPromise(unsure(input))).toBe("steer");
    expect(await Effect.runPromise(down(input))).toBe("steer");
  });
});
