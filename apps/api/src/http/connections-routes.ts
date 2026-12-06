import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Connections } from "../domains/connections/connections.ts";
import { as } from "./actor.ts";

/** The handlers of `ConnectionsApi` (spec 9.1.3, 11). */

export const ConnectionsHandlers = HttpApiBuilder.group(
  CompApi,
  "connections",
  Effect.fn(function* (handlers) {
    const connections = yield* Connections;

    return handlers
      .handle("list", () => as(connections.list))
      .handle("catalog", () => as(connections.catalog))
      .handle("logos", () => as(connections.logos))
      .handle("addCustom", ({ payload }) => as((who) => connections.addCustom(who, payload)))
      .handle("removeCustom", ({ params }) => as((who) => connections.removeCustom(who, params.id)))
      .handle("start", ({ params, payload }) =>
        as((who) => connections.start(who, params.id, payload)),
      )
      .handle("startPersonal", ({ payload }) =>
        as((who) => connections.startPersonal(who, payload)),
      )
      .handle("complete", ({ params, payload }) =>
        as((who) => connections.complete(who, params.id, payload)),
      )
      .handle("update", ({ params, payload }) =>
        as((who) => connections.update(who, params.id, payload)),
      )
      .handle("disconnect", ({ params }) => as((who) => connections.disconnect(who, params.id)))
      .handle("scan", ({ params }) => as((who) => connections.scan(who, params.id)))
      .handle("slackLink", () =>
        as((who) => Effect.map(connections.slack.linked(who), (linked) => ({ linked }))),
      );
  }),
);
