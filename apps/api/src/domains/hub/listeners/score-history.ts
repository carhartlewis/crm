import { utcDay } from "@comp/core/events";
import { Effect } from "effect";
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
    step(
      "score-history",
      Effect.gen(function* () {
        const days = unique(
          events.flatMap((event) =>
            event.type === "workspace.day_closed" ? [event.payload.day] : [],
          ),
        );

        // One day after another.
        for (const day of days) yield* ctx.writers.score.writeDay(ctx, day);

        const adopted = unique(
          events.flatMap((event) => (event.type === "framework.adopted" ? [event.subjectId] : [])),
        );

        if (adopted.length > 0) yield* ctx.writers.score.writeDay(ctx, utcDay(ctx.now), adopted);
      }),
    ),
};
