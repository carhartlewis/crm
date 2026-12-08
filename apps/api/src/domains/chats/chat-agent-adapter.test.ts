import { afterEach, describe, expect, test } from "bun:test";
import { Duration, Effect, Option } from "effect";
import { eveChatAgent } from "./chat-agent-adapter.ts";

const caller = { id: "user_1", name: "Ada", email: "ada@example.com", workspaceId: "ws_1" };

let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

/** An agent whose session stream opens and then never sends or ends. */
function stalledAgent() {
  const closed = Promise.withResolvers<void>();

  server = Bun.serve({
    port: 0,
    fetch: (request) => {
      request.signal.addEventListener("abort", () => closed.resolve());

      return new Response(new ReadableStream({ start: () => undefined }), {
        headers: { "content-type": "application/x-ndjson" },
      });
    },
  });

  return { url: new URL(`http://localhost:${server.port}`), closed: closed.promise };
}

describe("eve chat agent", () => {
  test("an interrupted session read closes its stream at the agent", async () => {
    const agent = stalledAgent();
    const chatAgent = eveChatAgent(agent.url, "secret");

    const result = await Effect.runPromise(
      chatAgent
        .readEvents(caller, "session_1", 0)
        .pipe(Effect.option, Effect.timeoutOption(Duration.millis(100))),
    );

    expect(Option.isNone(result)).toBe(true);

    const outcome = await Promise.race([
      agent.closed.then(() => "closed" as const),
      Bun.sleep(2000).then(() => "still open" as const),
    ]);

    expect(outcome).toBe("closed");
  });
});
