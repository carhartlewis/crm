import { Context, Effect, Layer, Option } from "effect";
import { AppConfig } from "../../../config.ts";
import {
  equalBytes,
  readTimestampResponse,
  type TimestampAnswer,
  timestampFacts,
  timestampRequest,
} from "./rfc3161.ts";

/**
 * The timestamp authority over HTTP (RFC 3161 section 3.4, ADR 0058). `stamp` never rejects: an
 * authority that is down, refuses or answers for another digest is a reason, not an error.
 */

export interface TimestampClient {
  readonly url: string;
  /** A token over `digest`, or a reason it could not get one. */
  readonly stamp: (digest: Uint8Array) => Promise<TimestampAnswer>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Asks the authority at `url` over HTTP (RFC 3161 section 3.4). */
export function timestampClient(
  url: string,
  options: { readonly fetch?: Fetch; readonly timeoutMs?: number } = {},
): TimestampClient {
  const fetchImpl = options.fetch ?? fetch;

  return {
    url,
    stamp: async (digest) => {
      const nonce = crypto.getRandomValues(new Uint8Array(8));

      try {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/timestamp-query",
            accept: "application/timestamp-reply",
          },
          body: timestampRequest(digest, nonce),
          signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        });

        if (!response.ok)
          return { ok: false, reason: `The authority answered ${response.status}.` };

        const answer = readTimestampResponse(new Uint8Array(await response.arrayBuffer()));

        if (!answer.ok) return answer;

        const facts = timestampFacts(answer.response);

        return facts && equalBytes(facts.digest, digest)
          ? answer
          : { ok: false, reason: "The token does not cover the manifest." };
      } catch (cause) {
        return {
          ok: false,
          reason: cause instanceof Error ? cause.message : "The authority did not answer.",
        };
      }
    },
  };
}

/** The authority as the capture service uses it: one effect per token. */
export interface TimestampAuthority {
  readonly url: string;
  readonly stamp: (digest: Uint8Array) => Effect.Effect<TimestampAnswer>;
}

/** A `TimestampClient` as an Effect seam; its `stamp` cannot reject. */
export const timestampAuthority = (client: TimestampClient): TimestampAuthority => ({
  url: client.url,
  stamp: (digest) => Effect.promise(() => client.stamp(digest)),
});

/** The configured timestamp authority (`EVIDENCE_TSA_URL`), or none. */
export class TimestampAuthorityPort extends Context.Service<
  TimestampAuthorityPort,
  { readonly authority: TimestampAuthority | null }
>()("@comp/api/browser-evidence/TimestampAuthorityPort") {
  static readonly layer = Layer.effect(
    TimestampAuthorityPort,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      return TimestampAuthorityPort.of({
        authority: Option.match(config.evidenceTsaUrl, {
          onNone: () => null,
          onSome: (url) => timestampAuthority(timestampClient(url.href)),
        }),
      });
    }),
  );
}
