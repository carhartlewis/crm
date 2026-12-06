import { createId, ID_PREFIXES } from "@comp/core/ids";
import {
  cleanEmail,
  cleanText,
  type EnrichmentContract,
  emailVerdict,
  phoneVerdict,
  readTregAnswer,
  type TregAnswer,
  type TregBody,
  TregError,
} from "@comp/core/enrichment";
import type { EmailStatus, PhoneStatus } from "@comp/core/records";
import { type CallUsage, priceFor, type UsageOrigin } from "@comp/core/usage";
import { Context, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { EnrichmentStore } from "./enrichment-store.ts";
import { NotAMember } from "./errors.ts";
import { TregClient } from "./treg-adapter.ts";

/**
 * Enrichment through treg (ADR 0027). Every paid call goes through `call`: it checks the caller
 * is a member, answers from our cache when it can, tags the treg call with the workspace and
 * writes one `usage_event` row with what it cost and what the workspace pays. It relays; the
 * agent decides what a result means. The cache is shared by every workspace (ADR 0028): answers
 * are public provider data, so a person or company is paid for once, whoever asks first.
 */

/** Who a call runs for, and what ran it; set by the server from a verified token. */
export interface EnrichmentCaller {
  readonly userId: string;
  readonly workspaceId: string;
  readonly origin: UsageOrigin;
  readonly record?: { readonly kind: string; readonly id: string } | null;
}

export interface EnrichmentRequest<C extends EnrichmentContract = EnrichmentContract> {
  readonly contract: C;
  readonly body: TregBody;
  /** Check the hit in the same call: email deliverability, or that a phone line is live. */
  readonly verify?: boolean;
  readonly prefer?: readonly string[];
}

export interface EnrichmentResult<C extends EnrichmentContract = EnrichmentContract> {
  /** What the call found, the same whether it came from treg or our cache. */
  readonly answer: TregAnswer<C>;
  readonly usage: CallUsage;
}

export type EnrichmentFailure = NotAMember | TregError;

export interface EnrichmentService {
  readonly call: <C extends EnrichmentContract>(
    caller: EnrichmentCaller,
    request: EnrichmentRequest<C>,
  ) => Effect.Effect<EnrichmentResult<C>, EnrichmentFailure>;
  /**
   * An email's mailbox verdict: the one a find or check already stored, else a check now (a paid
   * call filed under `caller`).
   */
  readonly emailStatus: (
    caller: EnrichmentCaller,
    email: string,
  ) => Effect.Effect<EmailStatus, EnrichmentFailure>;
  /** A phone number's line verdict from the find that returned it; null when we never saw it. */
  readonly phoneStatus: (phone: string) => Effect.Effect<PhoneStatus | null>;
}

export { NotAMember, TregError };

/** How long answers stay in our cache: found values a month, misses a week. */
export const HIT_TTL_SECONDS = 30 * 24 * 60 * 60;

export const MISS_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * One string per question: keys sorted, blanks dropped. The tools normalise identities (lower-case
 * emails and domains, one LinkedIn URL form) before they ask, so one person is one question.
 */
export function questionKey(request: EnrichmentRequest) {
  const entries = Object.entries(request.body)
    .filter(([, value]) => value !== undefined && value !== "")
    .toSorted(([left], [right]) => left.localeCompare(right));

  return JSON.stringify([request.contract, Boolean(request.verify), entries]);
}

const hash = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

// No workspace in the keys: one question has one answer for everyone (ADR 0028).
const answerKey = (request: EnrichmentRequest) =>
  `enrich:shared:answer:${hash(questionKey(request))}`;

const emailKey = (email: string) =>
  `enrich:shared:verdict:email:${hash(email.trim().toLowerCase())}`;

/** Digits only, so `+1 (843) 607-8601` and `+18436078601` are one number. */
const phoneDigits = (phone: string) => phone.replaceAll(/\D/g, "");

const phoneKey = (phone: string) => `enrich:shared:verdict:phone:${hash(phoneDigits(phone))}`;

const isEmailStatus = (value: string | null): value is EmailStatus =>
  value === "valid" ||
  value === "catch_all" ||
  value === "risky" ||
  value === "invalid" ||
  value === "unknown";

const isPhoneStatus = (value: string | null): value is PhoneStatus =>
  value === "live" || value === "dead" || value === "unchecked";

/** The verdicts a call carries, as KV entries, so a later fact needs no second check. */
function verdictsOf(answer: TregAnswer) {
  const output = answer.output;

  if (!output) return [];

  if (answer.contract === "people.email.find" && answer.check && "email" in output) {
    const email = cleanEmail(output.email);

    return email ? [[emailKey(email), emailVerdict(answer.check.verdict)] as const] : [];
  }

  if (answer.contract === "people.phone.find" && "phone" in output) {
    const phone = cleanText(output.phone, 40);

    return phone ? [[phoneKey(phone), phoneVerdict(answer.check)] as const] : [];
  }

  return [];
}

/** What one call spent, as the ledger files it. */
interface Spent {
  readonly costMicro: number;
  readonly priceMicro: number;
  readonly callId: string | null;
  readonly servedBy: string | null;
}

/** Enrichment, or null when the API has no treg token (the tools are then not listed). */
export class Enrichment extends Context.Service<Enrichment, EnrichmentService | null>()(
  "@comp/api/enrichment/Enrichment",
) {
  /** Needs `EnrichmentStore` and `TregClient`; null when `TregClient` is. */
  static readonly layer = Layer.effect(
    Enrichment,
    Effect.gen(function* () {
      const treg = yield* TregClient;
      const store = yield* EnrichmentStore;

      if (!treg) return null;

      const record = Effect.fnUntraced(function* (
        caller: EnrichmentCaller,
        contract: EnrichmentContract,
        outcome: CallUsage["outcome"],
        spent: Spent,
      ) {
        const id = createId(ID_PREFIXES.usage_event);

        yield* store.record({
          id,
          workspaceId: caller.workspaceId,
          userId: caller.userId,
          origin: caller.origin,
          contract,
          outcome,
          costMicro: spent.costMicro,
          priceMicro: spent.priceMicro,
          recordKind: caller.record?.kind ?? null,
          recordId: caller.record?.id ?? null,
          providerCallId: spent.callId,
          servedBy: spent.servedBy,
        });

        return id;
      });

      const call = Effect.fn("Enrichment.call")(function* <C extends EnrichmentContract>(
        caller: EnrichmentCaller,
        request: EnrichmentRequest<C>,
      ) {
        if (!(yield* store.isMember(caller.workspaceId, caller.userId))) {
          return yield* new NotAMember({ message: "Not a member of this workspace" });
        }

        const key = answerKey(request);
        const stored = yield* store.cached(key);
        const cached = stored ? readTregAnswer(request.contract, stored, null) : null;

        if (cached) {
          const usageId = yield* record(caller, request.contract, "cached", {
            costMicro: 0,
            priceMicro: 0,
            callId: null,
            servedBy: null,
          });

          const result: EnrichmentResult<C> = {
            answer: cached,
            usage: { usageId, priceMicro: 0, outcome: "cached" },
          };

          return result;
        }

        const answer = yield* treg.call({
          contract: request.contract,
          body: request.body,
          meta: {
            workspace: caller.workspaceId,
            user: caller.userId,
            origin: caller.origin,
            record: caller.record?.id,
          },
          verify: request.verify,
          prefer: request.prefer,
          idempotencyKey: crypto.randomUUID(),
        });

        const priceMicro = priceFor(answer.costMicro, yield* store.markupBps(caller.workspaceId));

        const usageId = yield* record(caller, request.contract, answer.outcome, {
          costMicro: answer.costMicro,
          priceMicro,
          callId: answer.callId,
          servedBy: answer.servedBy,
        });

        yield* store.cache(
          key,
          answer.body,
          answer.outcome === "hit" ? HIT_TTL_SECONDS : MISS_TTL_SECONDS,
        );

        // At most one verdict per call.
        for (const [verdictKey, verdict] of verdictsOf(answer)) {
          yield* store.cache(verdictKey, verdict, HIT_TTL_SECONDS);
        }

        const result: EnrichmentResult<C> = {
          answer,
          usage: { usageId, priceMicro, outcome: answer.outcome },
        };

        return result;
      }, dieOnStoreError);

      const emailStatus = Effect.fn("Enrichment.emailStatus")(function* (
        caller: EnrichmentCaller,
        email: string,
      ) {
        const known = yield* store.cached(emailKey(email));

        if (isEmailStatus(known)) return known;

        const checked = yield* call(caller, {
          contract: "people.email.verify",
          body: { email: email.trim().toLowerCase() },
        });

        const status = emailVerdict(checked.answer.output?.status);

        yield* store.cache(emailKey(email), status, HIT_TTL_SECONDS);

        return status;
      }, dieOnStoreError);

      const phoneStatus = Effect.fn("Enrichment.phoneStatus")(function* (phone: string) {
        const known = yield* store.cached(phoneKey(phone));

        return isPhoneStatus(known) ? known : null;
      }, dieOnStoreError);

      return Enrichment.of({ call, emailStatus, phoneStatus });
    }),
  );
}
