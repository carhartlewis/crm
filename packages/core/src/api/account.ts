import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Authentication, SessionUser } from "./authentication.ts";
import { Invalid } from "./errors.ts";

/** A picture a user chose, already cropped to a square in the browser, as base64. */
export const AvatarUpload = Schema.Struct({
  image: Schema.String.check(Schema.isMaxLength(1_500_000)),
});

export class AccountApi extends HttpApiGroup.make("account")
  .add(HttpApiEndpoint.get("me", "/me", { success: SessionUser }))
  /** Stores the picture and returns its URL; the client then saves it as the user's image. */
  .add(
    HttpApiEndpoint.post("avatar", "/avatar", {
      payload: AvatarUpload,
      success: Schema.Struct({ url: Schema.String }),
      error: [Invalid],
    }),
  )
  .middleware(Authentication)
  .prefix("/account") {}
