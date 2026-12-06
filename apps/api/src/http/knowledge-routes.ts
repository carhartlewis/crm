import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Intel } from "../domains/intel/intel.ts";
import { Memory } from "../domains/memory/memory.ts";
import { Skills } from "../domains/skills/skills.ts";
import { actor } from "./actor.ts";

/** What the workspace knows: its skills, its memory, and the facts the agent proposes. */

export const SkillsHandlers = HttpApiBuilder.group(CompApi, "skills", (handlers) =>
  Effect.gen(function* () {
    const skills = yield* Skills;

    return handlers
      .handle("list", () => Effect.flatMap(actor, skills.list))
      .handle("create", ({ payload }) =>
        Effect.flatMap(actor, (who) => skills.create(who, payload)),
      )
      .handle("discover", ({ query }) =>
        Effect.flatMap(actor, (who) => skills.discover(who, query.q)),
      )
      .handle("install", ({ payload }) =>
        Effect.flatMap(actor, (who) => skills.install(who, payload.sourceId)),
      )
      .handle("get", ({ params }) => Effect.flatMap(actor, (who) => skills.get(who, params.id)))
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(actor, (who) => skills.setEnabled(who, params.id, payload.enabled)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(actor, (who) => skills.remove(who, params.id)),
      );
  }),
);

export const MemoryHandlers = HttpApiBuilder.group(CompApi, "memory", (handlers) =>
  Effect.gen(function* () {
    const memory = yield* Memory;

    return handlers
      .handle("workspace", () => Effect.flatMap(actor, (who) => memory.knowledge(who, {})))
      .handle("company", ({ params }) =>
        Effect.flatMap(actor, (who) => memory.knowledge(who, { companyId: params.id })),
      )
      .handle("contact", ({ params }) =>
        Effect.flatMap(actor, (who) => memory.knowledge(who, { contactId: params.id })),
      )
      .handle("deal", ({ params }) =>
        Effect.flatMap(actor, (who) => memory.knowledge(who, { dealId: params.id })),
      )
      .handle("source", ({ params, query }) =>
        Effect.flatMap(actor, (who) => memory.source(who, { ...query, id: params.id })),
      )
      .handle("deleteSource", ({ params, query }) =>
        Effect.flatMap(actor, (who) => memory.deleteSource(who, { ...query, id: params.id })),
      )
      .handle("search", ({ query }) => Effect.flatMap(actor, (who) => memory.search(who, query)))
      .handle("addNote", ({ payload }) =>
        Effect.flatMap(actor, (who) => memory.addNote(who, payload)),
      )
      .handle("research", ({ payload }) =>
        Effect.flatMap(actor, (who) => memory.research(who, payload)),
      )
      .handle("forget", ({ payload }) =>
        Effect.flatMap(actor, (who) => memory.forget(who, payload)),
      )
      .handle("refresh", () => Effect.flatMap(actor, memory.refresh));
  }),
);

/** A member applies or dismisses a fact the agent proposed (ADR 0024). */
export const IntelHandlers = HttpApiBuilder.group(
  CompApi,
  "intel",
  Effect.fn(function* (handlers) {
    const intel = yield* Intel;

    return handlers.handle("decideFact", ({ params, payload }) =>
      Effect.flatMap(actor, (who) => intel.decideFact(who, params.id, payload.status)),
    );
  }),
);
