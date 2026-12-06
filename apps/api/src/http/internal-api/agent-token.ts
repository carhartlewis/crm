import { Context, Effect, Option } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { type HttpApiEndpoint, HttpApiError } from "effect/http-api";
import type { Auth, McpPrincipal, ProtectOptions } from "../../domains/auth/auth.ts";

/**
 * The agent's tokens on the internal API: the gateway's guard (`Auth.authorizeMcp`) answers a
 * missing or wrong token itself (401 with the sign-in challenge, or 403), exactly as the raw
 * routes did; a valid token gives the handler its `AgentCaller`.
 */

/** The verified caller of an agent route: the token's member, workspace, origin, record and step. */
export class AgentCaller extends Context.Service<AgentCaller, McpPrincipal>()(
  "@comp/api/http/AgentCaller",
) {}

/** What an endpoint answers when its JSON body does not match its schema. */
export class BodyHint extends Context.Service<BodyHint, string>()("@comp/api/http/BodyHint") {}

/** The endpoint's body hint, or `fallback`. */
export const bodyHintOf = (endpoint: HttpApiEndpoint.Top, fallback: string) =>
  Option.getOrElse(Context.getOption(endpoint.annotations, BodyHint), () => fallback);

/**
 * Turns the endpoint's payload (or `kind`) decoding failure into `refuse(hint)`, so the check keeps
 * the raw routes' message and status. Other failures pass on.
 */
export const refuseBadInput =
  <E>(
    endpoint: HttpApiEndpoint.Top,
    fallback: string,
    refuse: (message: string) => E,
    kind: "Payload" | "Query" = "Payload",
  ) =>
  <X>(error: X): Effect.Effect<never, E | X> =>
    HttpApiError.HttpApiSchemaError.is(error) && error.kind === kind
      ? Effect.fail(refuse(bodyHintOf(endpoint, fallback)))
      : Effect.fail(error);

/** Every answer of the internal API that the handler gives is private to its caller. */
export const privateAnswer = HttpServerResponse.setHeader("cache-control", "no-store");

type Checked =
  | { readonly passed: true; readonly principal: McpPrincipal }
  | { readonly passed: false; readonly response: HttpServerResponse.HttpServerResponse };

/**
 * The guard (`Auth.authorizeMcp`) for one kind of token, over the current request: the
 * principal, or the guard's own answer (unchanged) when it refused the token. A guard that
 * cannot answer (better-auth or the database down) ends the request in a 500.
 */
export const tokenCheck = Effect.fnUntraced(function* (
  auth: typeof Auth.Service,
  options: ProtectOptions = {},
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const web = yield* Effect.orDie(HttpServerRequest.toWeb(request));
  const verdict = yield* Effect.orDie(auth.authorizeMcp(web, options));

  const checked: Checked = verdict.passed
    ? verdict
    : { passed: false, response: HttpServerResponse.fromWeb(verdict.response) };

  return checked;
});
