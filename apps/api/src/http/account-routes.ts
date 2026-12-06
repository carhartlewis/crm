import { CompApi, CurrentUser, Invalid } from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { dieOnStoreError, storeCall } from "../platform/failures.ts";
import { Images } from "../platform/images.ts";

export const SystemHandlers = HttpApiBuilder.group(CompApi, "system", (handlers) =>
  handlers.handle("health", () => Effect.void),
);

export const AccountHandlers = HttpApiBuilder.group(CompApi, "account", (handlers) =>
  Effect.gen(function* () {
    const images = yield* Images;

    return handlers
      .handle("me", () =>
        Effect.gen(function* () {
          return yield* CurrentUser;
        }),
      )
      .handle("avatar", ({ payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const bytes = Uint8Array.fromBase64(payload.image);

          const url = yield* storeCall("images.uploadAvatar", () =>
            images.uploadAvatar(user.id, bytes),
          ).pipe(dieOnStoreError);

          if (!url) {
            return yield* Effect.fail(
              new Invalid({ message: "Choose a PNG, JPEG or WebP image under 1 MB" }),
            );
          }

          return { url };
        }),
      );
  }),
);
