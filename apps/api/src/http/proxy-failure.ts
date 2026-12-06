import {
  AgentUnavailable,
  Forbidden,
  Invalid,
  NoActiveWorkspace,
  NotFound,
  Unauthorized,
  WorkflowProblems,
} from "@comp/core/api";
import { Schema } from "effect";
import { HttpServerResponse } from "effect/http";

/** A proxied answer is private to the caller's session. */
export const PROXY_HEADERS = { "cache-control": "no-store", vary: "Cookie" };

const ProxyFailure = Schema.Union([
  Unauthorized,
  NotFound,
  NoActiveWorkspace,
  Forbidden,
  Invalid,
  AgentUnavailable,
  WorkflowProblems,
]);

const encodeProxyFailure = Schema.encodeSync(ProxyFailure);

/**
 * A proxy's refusal: the same error bodies and statuses the HttpApi endpoints send, never cached.
 * The agent proxies are raw routes because eve's NDJSON stream passes straight through.
 */
export function proxyFailure(error: typeof ProxyFailure.Type) {
  const status =
    error instanceof Unauthorized
      ? 401
      : error instanceof NotFound
        ? 404
        : error instanceof Invalid || error instanceof WorkflowProblems
          ? 400
          : error instanceof AgentUnavailable
            ? 502
            : 403;

  return HttpServerResponse.jsonUnsafe(encodeProxyFailure(error), {
    status,
    headers: PROXY_HEADERS,
  });
}

/** A path segment decoded; null when its escapes are broken. */
export const segment = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};
