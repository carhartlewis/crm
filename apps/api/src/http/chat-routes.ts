import { CompApi } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Chats } from "../domains/chats/chats.ts";
import { chatActor } from "./actor.ts";

export const ChatsHandlers = HttpApiBuilder.group(CompApi, "chats", (handlers) =>
  Effect.gen(function* () {
    const chats = yield* Chats;

    return handlers
      .handle("recommend", ({ payload }) =>
        Effect.flatMap(chatActor, (who) =>
          chats.recommend(who, payload.chatId, payload.draft, payload.context),
        ),
      )
      .handle("prewarm", () => Effect.flatMap(chatActor, chats.prewarm))
      .handle("create", ({ payload }) =>
        Effect.flatMap(chatActor, (who) => chats.create(who, payload)),
      )
      .handle("update", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) => chats.update(who, params.id, payload)),
      )
      .handle("remove", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.remove(who, params.id)),
      )
      .handle("summary", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.summary(who, params.id)),
      )
      .handle("share", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) => chats.share(who, params.id, payload.shared)),
      )
      .handle("history", ({ params }) =>
        Effect.flatMap(chatActor, (who) => chats.history(who, params.id)),
      )
      .handle("followUp", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) => chats.followUp(who, params.id, payload)),
      )
      .handle("startFile", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) =>
          chats.startFile(who, params.id, { filename: payload.filename, size: payload.size }),
        ),
      )
      .handle("storeFile", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) =>
          chats.storeFile(who, params.id, { filename: payload.filename, base64: payload.data }),
        ),
      )
      .handle("confirmFile", ({ params, payload }) =>
        Effect.flatMap(chatActor, (who) =>
          chats.confirmFile(who, params.id, { filename: payload.filename, url: payload.url }),
        ),
      );
  }),
);

export const SidebarHandlers = HttpApiBuilder.group(CompApi, "sidebar", (handlers) =>
  Effect.gen(function* () {
    const chats = yield* Chats;

    return handlers.handle("save", ({ payload }) =>
      Effect.flatMap(chatActor, (who) => chats.saveSidebar(who, payload)),
    );
  }),
);
