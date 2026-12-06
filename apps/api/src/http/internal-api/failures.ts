import { Schema } from "effect";
import { HttpApiSchema } from "effect/http-api";

/**
 * The internal API's failures (ADR 0062). The agent, the step runner and the desktop app read
 * these bodies, so each one keeps the exact body and status the raw routes sent: `{ message }`,
 * with no `_tag`. A failure that was sent with `cache-control: no-store` is declared with
 * {@link noStore}.
 */

const Message = { message: Schema.String };

export class BadRequest extends Schema.Error<BadRequest>("BadRequest")(Message, {
  httpApiStatus: 400,
}) {}

export class NotSignedIn extends Schema.Error<NotSignedIn>("NotSignedIn")(Message, {
  httpApiStatus: 401,
}) {}

export class Refused extends Schema.Error<Refused>("Refused")(Message, { httpApiStatus: 403 }) {}

export class Missing extends Schema.Error<Missing>("Missing")(Message, { httpApiStatus: 404 }) {}

export class Unprocessable extends Schema.Error<Unprocessable>("Unprocessable")(Message, {
  httpApiStatus: 422,
}) {}

export class ServerFailure extends Schema.Error<ServerFailure>("ServerFailure")(Message, {
  httpApiStatus: 500,
}) {}

export class UpstreamFailure extends Schema.Error<UpstreamFailure>("UpstreamFailure")(Message, {
  httpApiStatus: 502,
}) {}

export class NotConfigured extends Schema.Error<NotConfigured>("NotConfigured")(Message, {
  httpApiStatus: 503,
}) {}

/** A `{ message }` failure with the status a domain result names (memory, the engine). */
export const failureFor = (status: 400 | 403 | 404 | 502, message: string) =>
  status === 400
    ? new BadRequest({ message })
    : status === 403
      ? new Refused({ message })
      : status === 404
        ? new Missing({ message })
        : new UpstreamFailure({ message });

/** `self`, answered with fixed response `headers`. */
export const answeredWith = <S extends Schema.Top>(
  self: S,
  headers: { readonly [name: string]: string },
) =>
  self.pipe(
    HttpApiSchema.encodeToWithHeaders(
      {
        body: self,
        headers: Object.fromEntries(Object.keys(headers).map((name) => [name, Schema.String])),
      },
      {
        // SAFETY: the pair's `body` is `self`'s value; only the encoder runs on the server.
        decode: (pair) => (pair as { readonly body: S["Type"] }).body,
        encode: (body) => ({ body, headers }),
      },
    ),
  );

/** `self`, answered with `cache-control: no-store`. */
export const noStore = <S extends Schema.Top>(self: S) =>
  answeredWith(self, { "cache-control": "no-store" });
