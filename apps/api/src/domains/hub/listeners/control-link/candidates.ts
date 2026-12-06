import type { LinkSourceKind } from "@comp/core/compliance";
import type { JevQuestions } from "@comp/memory/jev";
import { Schema } from "effect";
import type { LinkPick } from "../../writers/links-pg.ts";

/**
 * What `control-link` asks Jev and how it reads the answer (spec 9.1.6): the candidate controls
 * ranked by shared words, one question per candidate, the picks, and the cache key.
 */

/** At or above this chance a control is linked (comp-neo `classification.ts`). */
export const LINK_FROM = 0.6;

/** Most candidate controls Jev chooses from. */
export const MAX_CANDIDATES = 8;

/** Most controls Jev links one source to. */
export const MAX_LINKS = 3;

/** How long a Jev answer is kept (spec 8.6). */
export const LINK_CACHE_SECONDS = 30 * 24 * 3600;

export interface CandidateControl {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** The control's ERL items. */
  readonly evidence: readonly { readonly id: string; readonly artifact: string }[];
}

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3),
  );

/**
 * Ranks controls by the words they share with the text, the best first; the ranking only picks
 * candidates, Jev decides the link (comp-neo's `rankCandidates`).
 */
export function rankCandidates<C extends Pick<CandidateControl, "id" | "name" | "description">>(
  text: string,
  controls: readonly C[],
  max = MAX_CANDIDATES,
): C[] {
  const wanted = words(text);

  return controls
    .flatMap((control) => {
      const have = words(`${control.name} ${control.description}`);
      const score = [...wanted].filter((word) => have.has(word)).length;

      return score > 0 ? [{ control, score }] : [];
    })
    .toSorted(
      (left, right) => right.score - left.score || left.control.id.localeCompare(right.control.id),
    )
    .slice(0, max)
    .map((ranked) => ranked.control);
}

/** One question per candidate (is it a gap there?) and, when it has items, which item a fix proves. */
export function linkQuestions(candidates: readonly CandidateControl[]): JevQuestions {
  const questions: Record<string, JevQuestions[string]> = {};

  candidates.forEach((candidate, index) => {
    questions[`link_c${index}`] = {
      type: "boolean",
      instructions: `Does \`source\` show that the security control \`controls.c${index}\` is not met? Answer yes only when the source is clearly evidence about that control.`,
      criteria: {
        true: `\`source\` is direct evidence about \`controls.c${index}\`: fixing it is part of meeting that control.`,
        false: `\`source\` is about something else, or only loosely related to \`controls.c${index}\`.`,
      },
    };

    if (candidate.evidence.length > 0) {
      questions[`item_c${index}`] = {
        type: "choice",
        instructions: `Which evidence item of \`controls.c${index}\` would a fix of \`source\` prove?`,
        criteria: {
          ...Object.fromEntries(
            candidate.evidence.map((item, itemIndex) => [`e${itemIndex}`, item.artifact]),
          ),
          none: "No evidence item here is what a fix of the source proves.",
        },
      };
    }
  });

  return questions;
}

/** Jev's answers to the picks: up to 3 controls at 0.6 or more, each with its item or none. */
export function picksOf(
  candidates: readonly CandidateControl[],
  answers: Readonly<
    Record<
      string,
      { readonly type: string; readonly probability: number; readonly choice?: string }
    >
  >,
): LinkPick[] {
  return candidates
    .flatMap((candidate, index) => {
      const link = answers[`link_c${index}`];

      if (link?.type !== "boolean" || link.probability < LINK_FROM) return [];

      const item = answers[`item_c${index}`];
      const chosen = item?.type === "choice" ? /^e(\d+)$/.exec(item.choice ?? "")?.[1] : undefined;
      const evidence = chosen === undefined ? undefined : candidate.evidence[Number(chosen)];

      return [
        {
          scfControlId: candidate.id,
          confidence: Math.round(link.probability * 1000) / 1000,
          evidenceCode: evidence?.id ?? null,
        },
      ];
    })
    .toSorted(
      (left, right) =>
        (right.confidence ?? 0) - (left.confidence ?? 0) ||
        left.scfControlId.localeCompare(right.scfControlId),
    )
    .slice(0, MAX_LINKS);
}

const CachedPicks = Schema.Array(
  Schema.Struct({
    scfControlId: Schema.String,
    confidence: Schema.NullOr(Schema.Number),
    evidenceCode: Schema.NullOr(Schema.String),
  }),
);

export const decodeCached = Schema.decodeUnknownOption(Schema.fromJsonString(CachedPicks));

/** The Redis key of a Jev answer (spec 8.6), under the KV's `comp` prefix. */
export const linkCacheKey = (releaseId: string, kind: LinkSourceKind, key: string) =>
  `jev:link:${releaseId}:${kind}:${key}`;
