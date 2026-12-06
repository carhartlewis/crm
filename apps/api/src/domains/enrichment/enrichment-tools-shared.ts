import {
  cleanDomain,
  cleanEmail,
  cleanText,
  type EnrichmentContract,
  FAILURE_MESSAGES,
  linkedinProfileUrl,
  type TregBody,
  TregError,
} from "@comp/core/enrichment";
import type { CallUsage } from "@comp/core/usage";
import { Effect, Schema } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { answer, refuse, type ToolResult } from "../comp-tools/agent-tool.ts";
import {
  type EnrichmentCaller,
  type EnrichmentRequest,
  type EnrichmentResult,
  type EnrichmentService,
  NotAMember,
} from "./enrichment.ts";

/** The input schemas and the relay the enrichment tools share (ADR 0027). */

/** The most rows one search may ask for: search is billed per row. */
export const SEARCH_LIMIT = 50;

export const Text = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.String)).annotate({ description });

export const Limit = Schema.optional(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SEARCH_LIMIT })),
);

export const Identity = {
  email: Text("A work email."),
  linkedin_url: Text("Their LinkedIn profile URL (linkedin.com/in/…)."),
  full_name: Text("Their full name; pair it with `domain`."),
  domain: Text("Their company's website domain, such as acme.com."),
};

interface IdentityInput {
  readonly email?: string | null | undefined;
  readonly linkedin_url?: string | null | undefined;
  readonly full_name?: string | null | undefined;
  readonly domain?: string | null | undefined;
}

/** A person's identity as treg takes it, normalised so one person is one cached question. */
export function identity(input: IdentityInput) {
  return {
    email: cleanEmail(input.email) ?? undefined,
    linkedin_url: linkedinProfileUrl(input.linkedin_url) ?? undefined,
    full_name: cleanText(input.full_name, 160) ?? undefined,
    domain: cleanDomain(input.domain) ?? undefined,
  } satisfies TregBody;
}

type IdentityBody = ReturnType<typeof identity>;

export const enough = (body: IdentityBody) =>
  Boolean(body.email || body.linkedin_url || (body.full_name && body.domain));

export const NOT_ENOUGH =
  "Give a work email, a LinkedIn profile URL, or a full name with the company's domain.";

export const nothing = (usage: CallUsage, note: string) => ({ found: false, note, usage });

/** Trimmed text, or undefined so it isn't sent. */
export const given = (value: string | null | undefined) => value?.trim() || undefined;

const LOOKUP_FAILED = "The lookup failed. Try again later.";

/** A failure as a short refusal the model reads (never treg's body). */
export function failed(error: NotAMember | TregError | StoreError): ToolResult {
  if (error instanceof TregError) return refuse(FAILURE_MESSAGES[error.reason]);

  if (error instanceof NotAMember) return refuse("You are not a member of this workspace.");

  return refuse(LOOKUP_FAILED);
}

/** The caller's enrichment calls, each answered by `reply`; any failure becomes a refusal. */
export function relayFor(enrichment: EnrichmentService, caller: EnrichmentCaller) {
  return <C extends EnrichmentContract, R>(
    request: EnrichmentRequest<C>,
    reply: (result: EnrichmentResult<C>) => R | Effect.Effect<R, StoreError>,
  ): Effect.Effect<ToolResult> =>
    enrichment.call(caller, request).pipe(
      Effect.flatMap((result) => {
        const replied = reply(result);

        return Effect.isEffect(replied) ? replied : Effect.succeed(replied);
      }),
      Effect.map(answer),
      Effect.catch((error) => Effect.succeed(failed(error))),
      Effect.catchDefect(() => Effect.succeed(refuse(LOOKUP_FAILED))),
    );
}
