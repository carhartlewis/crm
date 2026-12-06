import { Effect, Schema } from "effect";
import { run } from "../comp-tools/agent-tool.ts";
import type { Actor } from "../records/record-writes.ts";
import type { Origin } from "./context.ts";

/** The input schemas and helpers the compliance tools share (spec 11). */

/** Who calls a compliance tool: the actor, and whether a chat or a workflow step runs it. */
export interface ToolContext {
  readonly actor: Actor;
  readonly origin: Origin;
  readonly fromWorkflow: boolean;
}

export const Id = (description: string) => Schema.String.annotate({ description });

export const Optional = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.String)).annotate({ description });

export const Time = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.String)).annotate({
    description: `${description} An ISO date or time; null clears it.`,
  });

export const Member = Schema.optional(Schema.NullOr(Schema.String)).annotate({
  description: "A member's user id from comp__list_members; null leaves it unassigned.",
});

export const Limit = Schema.optional(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
);

export const Level = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));

export const Scores = {
  inherent_likelihood: Schema.optional(Schema.NullOr(Level)),
  inherent_impact: Schema.optional(Schema.NullOr(Level)),
  residual_likelihood: Schema.optional(Schema.NullOr(Level)),
  residual_impact: Schema.optional(Schema.NullOr(Level)),
};

/** A write's answer: `value` once the service call succeeds. */
export const done = <A, V>(effect: Effect.Effect<A, { readonly message: string }>, value: V) =>
  run(effect.pipe(Effect.as(value)));
