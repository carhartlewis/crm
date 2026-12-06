import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Fields } from "../domains/fields/fields.ts";
import { Workflows } from "../domains/workflows/workflows.ts";
import { actor } from "./actor.ts";

export const FieldsHandlers = HttpApiBuilder.group(
  CompApi,
  "fields",
  Effect.fn(function* (handlers) {
    const fields = yield* Fields;
    const workflows = yield* Workflows;

    return handlers
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) => fields.create(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => fields.update(who, params.id, payload)),
      )
      .handle("reorder", ({ payload }) =>
        Effect.flatMap(actor, (who) => fields.reorder(who, payload.entity, payload.ids)),
      )
      .handle("createOption", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => fields.createOption(who, params.id, payload)),
      )
      .handle("updateOption", ({ params, payload }) =>
        Effect.flatMap(actor, (who) =>
          fields.updateOption(who, params.id, params.optionId, payload),
        ),
      )
      .handle("reorderOptions", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => fields.reorderOptions(who, params.id, payload.ids)),
      )
      .handle("putValue", ({ payload }) =>
        Effect.flatMap(actor, (who) => fields.putValue(who, payload)),
      )
      .handle("fillEstimate", ({ params, query }) =>
        Effect.gen(function* () {
          const who = yield* actor;
          const refill = query.refill === "1" || query.refill === "true";

          return yield* workflows.fillEstimate(
            who,
            yield* fields.fillTarget(who, params.id, refill),
          );
        }),
      )
      .handle("fill", ({ params, payload }) =>
        Effect.gen(function* () {
          const who = yield* actor;
          const refill = payload.refill === true;
          const target = yield* fields.fillTarget(who, params.id, refill);

          return yield* workflows.startFill(who, target, { refill, pressId: payload.pressId });
        }),
      );
  }),
);
