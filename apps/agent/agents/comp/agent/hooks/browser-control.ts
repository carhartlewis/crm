import { defineHook } from "eve/hooks";
import { returnControlOnMessage } from "../../../../shared/browser/control.ts";
import { compCaller } from "../lib/comp-caller.ts";

const warn = (cause: unknown) => console.warn("browser: returning control failed", cause);

/**
 * A message from the person who took control of the chat's browser hands it back to the agent,
 * for a new turn and for a message that steers the running one. It runs before the turn's next
 * model call, so the agent never answers "the browser is in your hands".
 */
export default defineHook({
  events: {
    async "delivery.consumed"(event, ctx) {
      await returnControlOnMessage(
        ctx.session.id,
        compCaller(ctx.session.auth.current),
        event.data.parts.length > 0,
      ).catch(warn);
    },
  },
});
