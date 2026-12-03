import { defineHook } from "eve/hooks";
import { compCaller } from "../lib/comp-caller.ts";
import { compToken } from "../lib/comp-token.ts";
import { apiUrl } from "../lib/gateway.ts";
import { settlement } from "../lib/workflow-settle.ts";

const SETTLE_TIMEOUT_MS = 10_000;

/** Tells the API how an agent step's turn ended; the API reads the typed result itself. */
async function report(auth: Parameters<typeof compCaller>[0], sessionId: string, outcome: string) {
  const caller = compCaller(auth);
  const body = settlement(caller, sessionId, outcome);

  if (!caller || !body) return;

  const token = await compToken(caller);

  if (!token) return;

  const response = await fetch(new URL("/api/agent/workflows/settle", apiUrl), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SETTLE_TIMEOUT_MS),
  });

  if (!response.ok) throw new Error(`Comp AI refused the step's outcome (${response.status})`);
}

const warn = (cause: unknown) => console.warn("workflows: settling the agent step failed", cause);

/**
 * A workflow's agent step (spec 4.3, 5.1) ends with its turn. When the turn settles, or pauses
 * for an answer that nobody in a workflow can give, the API reads the turn's typed result, marks
 * the step and advances the run. If this report is lost, the engine's reaper settles the step when
 * its lease ends.
 */
export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      await report(ctx.session.auth.current, ctx.session.id, event.data.outcome).catch(warn);
    },
    async "turn.paused"(_event, ctx) {
      await report(ctx.session.auth.current, ctx.session.id, "paused").catch(warn);
    },
  },
});
