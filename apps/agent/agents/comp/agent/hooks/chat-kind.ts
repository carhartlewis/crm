import { calls } from "eve/events";
import { defineHook } from "eve/hooks";
import { chatActivity } from "../lib/chat-kind.ts";
import { hasChat } from "../lib/chat-title.ts";
import { compCaller } from "../lib/comp-caller.ts";
import { compToken } from "../lib/comp-token.ts";
import { apiUrl } from "../lib/gateway.ts";

const REPORT_TIMEOUT_MS = 10_000;

const warn = (cause: unknown) =>
  console.warn("chat kind: reporting the turn's tools failed", cause);

/**
 * When a chat's turn ends, the agent tells Comp AI which tools the turn ran, so the chat's row on
 * Overview says what it did (ADR 0064): research, a preview, the browser. The API maps the names
 * to a kind and only ever raises it. A capture raises it to evidence at upload, not here.
 *
 * Only for chats from Comp AI, as for titles: a workflow step's session has no chat row. The
 * handler doesn't await the request, so the next turn never waits for it; a failure only logs.
 */
export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      const caller = compCaller(ctx.session.auth.current);

      if (!hasChat(caller)) return;

      const body = chatActivity(
        ctx.session.id,
        calls(ctx.view, { kind: "tool", turnId: event.data.turnId }),
      );

      if (!body) return;

      void (async () => {
        const token = await compToken(caller);

        if (!token) return;

        const response = await fetch(new URL("/api/agent/chats/activity", apiUrl), {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
        });

        if (!response.ok) throw new Error(`Comp AI refused the chat's tools (${response.status})`);
      })().catch(warn);
    },
  },
});
