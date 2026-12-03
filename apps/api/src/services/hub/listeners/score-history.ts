import { utcDay } from "@comp/core/events";
import type { Listener } from "../listener.ts";
import { step, unique } from "./run.ts";

/**
 * `score-history` (spec 7.5, 8.4): one `framework_score_day` row per active framework when a day
 * closes, and one for a framework when it is adopted.
 */
export const scoreHistory: Listener = {
  id: "score-history",
  version: 1,
  events: ["workspace.day_closed", "framework.adopted"],
  emits: [],
  subject: (event) => event.workspaceId,
  apply: (events, _prepared, ctx) =>
    step("score-history", async () => {
      const days = unique(
        events.flatMap((event) =>
          event.type === "workspace.day_closed" ? [event.payload.day] : [],
        ),
      );

      for (const day of days) {
        // oxlint-disable-next-line no-await-in-loop -- one day after another.
        await ctx.writers.score.writeDay(ctx, day);
      }

      const adopted = unique(
        events.flatMap((event) => (event.type === "framework.adopted" ? [event.subjectId] : [])),
      );

      if (adopted.length > 0) await ctx.writers.score.writeDay(ctx, utcDay(ctx.now), adopted);
    }),
};
