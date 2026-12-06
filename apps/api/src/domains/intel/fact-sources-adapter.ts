/**
 * What recording a fact asks outside the store: Jev's reading of a member's value, a copy of a
 * person photo, and the mailbox and line checks (ADR 0025, 0027). Each answers and never fails:
 * an unavailable judge reads `unsure`, a photo that won't copy is null, a check that fails is
 * `unknown`.
 */
import type { EmailStatus, FactJudgement, PhoneStatus } from "@comp/core/records";
import { gatewayJev } from "@comp/memory/jev-gateway";
import type { JevClient } from "@comp/memory/jev";
import { Context, Effect, Layer, Option } from "effect";
import { AppConfig } from "../../config.ts";
import { Images } from "../../platform/images.ts";
import { Enrichment } from "../enrichment/enrichment.ts";

/** How sure Jev must be before its reading counts; below it the fact is `unsure`. */
export const JUDGEMENT_THRESHOLD = 0.8;

/** How long a fact waits for Jev; past it, the fact is `unsure`. */
export const JUDGEMENT_WAIT_MS = 4000;

/** Who is acting: the session user (or the agent's caller) and their active workspace. */
export interface IntelActor {
  readonly userId: string;
  readonly activeWorkspaceId: string | null;
}

/** Jev's reading of a new value against a member's own (see `FactJudgement`). */
export type FactJudge = (input: {
  field: string;
  current: string;
  proposed: string;
  evidence: readonly string[];
}) => Effect.Effect<FactJudgement>;

/** Copies a person photo from context.dev into storage for a contact; null when it can't. */
export type ContactPhotos = (contactId: string, source: string) => Effect.Effect<string | null>;

/**
 * Mailbox and line checks for email and phone facts (ADR 0027): a found address is a guess until
 * checked, so its check, not the agent's score, decides whether it fills the contact.
 */
export interface FactChecks {
  /** The email's verdict: one a find already stored, else a check now (filed under the actor). */
  readonly email: (actor: IntelActor, email: string) => Effect.Effect<EmailStatus>;
  /** The line verdict from the find that returned this number; null when it was never seen. */
  readonly phone: (phone: string) => Effect.Effect<PhoneStatus | null>;
}

export interface FactSourcesService {
  readonly judge: FactJudge | null;
  readonly photos: ContactPhotos | null;
  readonly checks: FactChecks | null;
}

/**
 * Jev (a decision model) reads a value the agent found against the one a member typed: the same
 * thing in other words, or a real change such as a new job. Unsure, slow or unavailable reads as
 * `unsure`, and the shared rules then keep the member's value or ask (ADR 0025).
 */
export function jevFactJudge(jev: JevClient): FactJudge {
  return ({ field, current, proposed, evidence }) =>
    // Cannot reject: `.catch(() => null)` below makes any failure of Jev an `unsure`.
    Effect.promise(() =>
      jev
        .decide(
          {
            state: { field, memberValue: current, foundValue: proposed, evidence: [...evidence] },
            questions: {
              reading: {
                type: "choice",
                instructions:
                  "A Comp AI member typed memberValue for a contact's field. Research found foundValue, with evidence. Decide how foundValue relates to memberValue.",
                criteria: {
                  same: "They say the same thing in different words, abbreviations or formats.",
                  update:
                    "foundValue is newer or more correct, and the evidence shows it (such as a new job or a corrected profile link).",
                  unsure: "They differ and the evidence does not show which is right.",
                },
              },
            },
          },
          AbortSignal.timeout(JUDGEMENT_WAIT_MS),
        )
        .catch(() => null),
    ).pipe(
      Effect.map((result): FactJudgement => {
        const answer = result?.answers["reading"];

        if (answer?.type !== "choice" || answer.probability < JUDGEMENT_THRESHOLD) return "unsure";

        const choice: string = answer.choice;

        return choice === "same" || choice === "update" ? choice : "unsure";
      }),
    );
}

export class FactSources extends Context.Service<FactSources, FactSourcesService>()(
  "@comp/api/intel/FactSources",
) {
  /** Jev through the AI gateway when it has a key, storage's photo copy, and treg's checks. */
  static readonly layer = Layer.effect(
    FactSources,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const images = yield* Images;
      const enrichment = yield* Enrichment;

      return FactSources.of({
        judge: Option.isSome(config.aiGatewayApiKey) ? jevFactJudge(gatewayJev()) : null,
        photos: (contactId, source) =>
          Effect.tryPromise(() => images.contactPhoto(contactId, source)).pipe(
            Effect.orElseSucceed(() => null),
          ),
        checks: enrichment
          ? {
              // Facts are recorded while researching; a check they need is filed under research.
              email: (actor, email) =>
                actor.activeWorkspaceId
                  ? enrichment
                      .emailStatus(
                        {
                          userId: actor.userId,
                          workspaceId: actor.activeWorkspaceId,
                          origin: "research",
                        },
                        email,
                      )
                      .pipe(Effect.orElseSucceed((): EmailStatus => "unknown"))
                  : Effect.succeed("unknown"),
              phone: (phone) => enrichment.phoneStatus(phone),
            }
          : null,
      });
    }),
  );
}
